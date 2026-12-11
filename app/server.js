// Minimal chatbot backend: wraps `codex exec --json` and returns reply + token usage.
// Stateless by design: the browser sends the history, so any container can serve any request.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const os = require("node:os");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 3000);
const MODEL = process.env.CODEX_MODEL || "gpt-6-luna";
const TIMEOUT_MS = Number(process.env.CODEX_TIMEOUT_MS || 120000);
const MAX_HISTORY = 40;
const MAX_MSG_CHARS = 4000;
const PUBLIC_DIR = path.join(__dirname, "public");

// When the chat is embedded in another site (the notes gallery on Amplify), the browser calls
// this server cross-origin, so it needs CORS headers and a way to know who is asking.
//   ALLOWED_ORIGIN  the one origin allowed to call us, e.g. https://main.xxxx.amplifyapp.com
//   LOGIN_URL       the gallery's Login function URL. A bearer token is valid if that function
//                   accepts it, so the chat shares the gallery's login and nothing new to manage.
// Both are optional: with neither set, the server behaves exactly as before (local use).
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const LOGIN_URL = process.env.LOGIN_URL || "";
//   CHAT_TOKEN      a simple shared password, for deployments with nothing else to check against
//                   (a public Lambda Function URL, for example). The caller sends it as
//                   "Authorization: Bearer <token>". Can be combined with LOGIN_URL: either one admits.
const CHAT_TOKEN = process.env.CHAT_TOKEN || "";
const CORS_HEADERS = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization,content-type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Vary": "Origin",
};

// Remember tokens that were just accepted, so a conversation does not call the Login function
// once per message. Short on purpose: a changed token takes effect within a minute.
const TOKEN_TTL_MS = 60_000;
const tokenCache = new Map();

// Compare two secrets without leaking how many leading characters matched (hash both first so
// the lengths are equal, then use a constant-time comparison).
function sameSecret(a, b) {
  const hash = (s) => crypto.createHash("sha256").update(s).digest();
  return crypto.timingSafeEqual(hash(a), hash(b));
}

async function isAuthorized(req) {
  if (!LOGIN_URL && !CHAT_TOKEN) return true; // nothing configured: local use, no login
  const header = req.headers["authorization"] || "";
  if (!header.startsWith("Bearer ")) return false;
  const token = header.slice("Bearer ".length);
  if (!token) return false;

  if (CHAT_TOKEN && sameSecret(token, CHAT_TOKEN)) return true;
  if (!LOGIN_URL) return false;

  const cachedUntil = tokenCache.get(token);
  if (cachedUntil && cachedUntil > Date.now()) return true;

  try {
    const response = await fetch(LOGIN_URL, {
      method: "POST",
      body: token,
      // The Login function is Java on Lambda and calls a second Java function, so after a quiet
      // period BOTH start cold and the first check can take 5 to 10 seconds. 5 s turned that first
      // message into a false "incorrect token". Later checks are served from the cache above.
      signal: AbortSignal.timeout(20000),
    });
    if (response.ok) {
      tokenCache.set(token, Date.now() + TOKEN_TTL_MS);
      return true;
    }
  } catch {
    // fail closed: if the Login function cannot be reached, nobody gets in
  }
  tokenCache.delete(token);
  return false;
}

function buildPrompt(messages) {
  const lines = messages.map(
    (m) => `${m.role === "assistant" ? "Assistant" : "User"}: ${m.content}`
  );
  return (
    "You are a friendly chat assistant. Do not use tools or run commands. " +
    "Reply to the last user message, using the conversation below as context.\n\n" +
    lines.join("\n") +
    "\nAssistant:"
  );
}

// Runs codex headless and parses its JSONL event stream.
function runCodex(prompt) {
  return new Promise((resolve, reject) => {
    const args = [
      "exec",
      "--model", MODEL,
      "--json",
      "--skip-git-repo-check",
      "--sandbox", "read-only",
      prompt,
    ];
    // No shell: the prompt is passed as a single argv entry, so no injection.
    const child = spawn("codex", args, {
      cwd: os.tmpdir(),
      stdio: ["ignore", "pipe", "pipe"],
    });

    let out = "";
    let err = "";
    // Where does the time go? Milliseconds since the process was started, for the first byte of
    // output and for the first time each kind of Codex event appears. Written to the log with
    // every chat, so a slow reply can be split into "Codex starting up" and "waiting for the model".
    const startedAt = Date.now();
    const phases = {};
    let partial = "";
    const mark = (name) => { if (!(name in phases)) phases[name] = Date.now() - startedAt; };
    const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT_MS);
    child.stdout.on("data", (d) => {
      mark("first_stdout");
      out += d;
      partial += d;
      const lines = partial.split("\n");
      partial = lines.pop(); // the last piece may be an unfinished line
      for (const line of lines) {
        if (!line.startsWith("{")) continue;
        try { mark(JSON.parse(line).type); } catch { /* not JSON */ }
      }
    });
    child.stderr.on("data", (d) => { mark("first_stderr"); err += d; });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      let reply = "";
      let usage = null;
      for (const line of out.split("\n")) {
        if (!line.startsWith("{")) continue;
        try {
          const ev = JSON.parse(line);
          if (ev.type === "item.completed" && ev.item?.type === "agent_message") {
            reply = ev.item.text;
          } else if (ev.type === "turn.completed") {
            usage = ev.usage;
          } else if (ev.type === "turn.failed" || ev.type === "error") {
            err += " " + JSON.stringify(ev);
          }
        } catch { /* ignore non-JSON lines */ }
      }
      if (!reply) {
        return reject(new Error(`codex exited ${code}: ${err.slice(-500) || "no reply"}`));
      }
      phases.exit = Date.now() - startedAt;
      resolve({ reply, usage, phases });
    });
  });
}

// How many chat requests this container has handled, and how long it has been alive. On Lambda a
// brand-new container has chatNumber 1 and a small uptime: that is how a cold start shows in the log.
let chatNumber = 0;

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (c) => {
      body += c;
      if (body.length > 200_000) { reject(new Error("body too large")); req.destroy(); }
    });
    req.on("end", () => resolve(body));
  });
}

function send(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json", ...CORS_HEADERS });
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  // Browser preflight for cross-origin calls (sent before any POST with an Authorization header).
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    return res.end();
  }

  // Health check for the load balancer / container HEALTHCHECK. Never needs a token.
  if (req.method === "GET" && req.url === "/healthz") return send(res, 200, { ok: true });

  if (req.method === "POST" && req.url === "/api/chat") {
    if (!(await isAuthorized(req))) return send(res, 401, { error: "Missing or incorrect token." });
    try {
      const { messages } = JSON.parse(await readBody(req));
      if (!Array.isArray(messages) || messages.length === 0 || messages.length > MAX_HISTORY ||
          messages.some((m) => !["user", "assistant"].includes(m?.role) ||
                               typeof m.content !== "string" || m.content.length > MAX_MSG_CHARS) ||
          messages[messages.length - 1].role !== "user") {
        return send(res, 400, { error: "invalid messages" });
      }
      const started = Date.now();
      const n = ++chatNumber;
      const { reply, usage, phases } = await runCodex(buildPrompt(messages));
      console.log(JSON.stringify({
        msg: "chat", model: MODEL, ms: Date.now() - started, usage,
        chatNumber: n, containerUptimeS: Math.round(process.uptime()), phases,
      }));
      return send(res, 200, { reply, usage, model: MODEL, ms: Date.now() - started });
    } catch (e) {
      console.error(JSON.stringify({ msg: "chat_error", error: String(e.message || e) }));
      return send(res, 500, { error: "chat failed" });
    }
  }

  if (req.method === "GET") {
    const file = req.url === "/" ? "index.html" : path.basename(req.url.split("?")[0]);
    const full = path.join(PUBLIC_DIR, file);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      const type = file.endsWith(".html") ? "text/html" : "text/plain";
      res.writeHead(200, { "Content-Type": `${type}; charset=utf-8` });
      return fs.createReadStream(full).pipe(res);
    }
  }
  send(res, 404, { error: "not found" });
});

server.listen(PORT, () => console.log(JSON.stringify({ msg: "listening", port: PORT, model: MODEL })));
process.on("SIGTERM", () => server.close(() => process.exit(0))); // graceful stop on ECS deploys
