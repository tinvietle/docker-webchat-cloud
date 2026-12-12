# Luna Chat: run a Docker container locally, then on AWS Lambda

A tiny chat web app packed as a Docker image. Each message runs the **Codex CLI** (`codex exec`) and the page shows
how many tokens the reply used.

You will run the **same image** twice:

1. **On your own computer**, with Docker.
2. **On AWS Lambda**, through the AWS Console (no code to write, only clicks).

```
student/
├── app/            the app and its Dockerfile (this is what you build)
│   ├── Dockerfile
│   ├── server.js            web server: /api/chat, /healthz and the chat page
│   ├── public/index.html    the chat page with the token-usage panel
│   ├── entrypoint.sh        runs first: gets your Codex login, then starts the server
│   ├── fetch-secret.js      reads the login from AWS Secrets Manager (used on Lambda)
│   └── package.json, package-lock.json
├── docker-compose.yml   the same local run, written as a file (Option 2 in Part A)
├── .gitattributes  keeps shell scripts on Unix line endings, also when cloned on Windows
├── test-events/    two JSON events for testing the Lambda from the console
└── README.md       this file
```

**How a conversation works.** The browser keeps the whole conversation and sends it with every message. The
server remembers nothing between messages: each call starts a fresh `codex exec` with the history pasted in.
Closing the page ends the chat. This "no memory on the server" design is what lets the same image run on Lambda.

---

## 0. What you need

| Need | Notes |
|---|---|
| **Docker** | `docker --version` should work |
| **A ChatGPT login for Codex** | Install Codex and run `codex login` once. This creates **`~/.codex/auth.json`** |
| For Lambda only: an **AWS account**, and the **AWS CLI** logged in | `aws sts get-caller-identity` should print your account |

> **`auth.json` is a password.** It is your ChatGPT login. Never commit it to Git, never paste it in a chat, and never
> put it inside an image. This project is built so it is only ever handed to the container at start-up.

---

## Part A. Run it on your computer

Two ways to start the same container locally. Do **both** once, and compare them.
You can run either one first, but stop one before starting the other: both use port 3000.

| | Option 1: `docker run` | Option 2: `docker compose` |
|---|---|---|
| Commands | `docker build` then a long `docker run` | one: `docker compose up --build` |
| Settings live in | your command line | `docker-compose.yml` (readable, can be kept in Git) |
| Good for | seeing every setting, one by one | everyday use |

### Option 1. `docker build` and `docker run`

**1a. Build the image** (from this folder, `student/`):
```bash
docker build -t luna-chat ./app
```
The first build takes a few minutes: it downloads Node, the Codex CLI (about 400 MB) and the AWS SDK.

**1b. Run it, pointing to your `auth.json`:**
```bash
docker run --rm -p 127.0.0.1:3000:3000 \
  --user "$(id -u):$(id -g)" \
  -e HOME=/tmp/h --tmpfs /tmp:exec,mode=1777 \
  -v "$HOME/.codex/auth.json:/run/secrets/codex-auth.json:ro" \
  luna-chat
```
To use a login file somewhere else, change only the path **before** the first colon in the `-v` line.

What each part does:

| Option | Why |
|---|---|
| `-p 127.0.0.1:3000:3000` | Page on http://localhost:3000, reachable **only from your computer**. This app has no password by default, so don't expose it to the network. |
| `--user "$(id -u):$(id -g)"` | Runs the container as **you**, so it can read your private `auth.json` |
| `-v ...:/run/secrets/codex-auth.json:ro` | Hands the login file to the container, read-only. The container copies it into its own memory, so **your original is never changed** |
| `-e HOME=/tmp/h --tmpfs /tmp...` | A writable scratch folder in memory (Codex stores its state under `$HOME/.codex`) |
| `--rm` | Deletes the container when it stops. The *image* stays. |

Stop with `Ctrl+C`.

**Windows (PowerShell).** Four things differ from the Linux/macOS command above:

```powershell
docker run --rm -p 127.0.0.1:3000:3000 `
  -e HOME=/tmp/h --tmpfs /tmp:exec,mode=1777 `
  -v "$env:USERPROFILE\.codex\auth.json:/run/secrets/codex-auth.json:ro" `
  luna-chat
```
* The line continuation is a **backtick** `` ` ``, not a backslash.
* There is **no `--user`** line (`id` does not exist on Windows). Docker Desktop mounts Windows files so the container can read them.
* The path **left** of the first colon is a Windows path (`$env:USERPROFILE` is `C:\Users\<you>`). The path on the **right** stays a Linux path.
* Use **PowerShell or WSL2**, not Git Bash: Git Bash rewrites `/run/secrets/...` into a Windows path and the mount breaks
  (`MSYS_NO_PATHCONV=1` before the command avoids that).

> Tested on Linux and Windows. macOS was not tested: the Linux command should work there, and for Option 2 set
> `LOCAL_UID` and `LOCAL_GID` as shown below.

### Option 2. `docker compose`

Open `docker-compose.yml` first: every setting from Option 1 is in it (`ports`, `user`, `environment`, `tmpfs`,
`secrets`), plus `build: ./app`, which builds the image for you.

```bash
docker compose up --build        # build and start; Ctrl+C to stop
docker compose down              # remove the container afterwards
```
Optional settings, set in the terminal **before** `docker compose up`:
```bash
export CODEX_AUTH_FILE=/path/to/auth.json      # default: ~/.codex/auth.json
export LOCAL_UID=$(id -u) LOCAL_GID=$(id -g)   # default 1000/1000; on macOS your id is often 501, so set this
```
**Windows (PowerShell):** nothing is needed for the default. The compose file uses `~/.codex/auth.json` when `HOME`
is set, and `%USERPROFILE%\.codex\auth.json` when it is not. To use another file:
```powershell
$env:CODEX_AUTH_FILE = "C:\path\to\auth.json"
```
Useful extras: `docker compose logs -f` follows the log, and `docker compose up -d` starts it in the background.

### Use it (both options)
Open **http://localhost:3000**, type a message, and watch the **Token usage** panel on the right:
input, cached input, output and reasoning tokens for the last reply, plus session totals and the time taken.

*Optional password:* add `-e CHAT_TOKEN=pick-something` to the `docker run` command (Option 1), or
`CHAT_TOKEN: pick-something` under `environment:` in `docker-compose.yml` (Option 2), restart, and type that value
into the **Access token** field on the page. Without it, anyone who can reach the port can chat.

**Compare the two.** Which was easier to type? Where would you look to find out which port the app uses? What would
you change to add a password? This is why teams keep their run settings in a compose file.

### If something goes wrong locally
| What you see | Cause and fix |
|---|---|
| `cp: cannot open '/run/secrets/codex-auth.json' ... Permission denied` | The container user cannot read your `auth.json`. Run the container as yourself: the `--user` option (Option 1), or `LOCAL_UID`/`LOCAL_GID` (Option 2) |
| Container stops at once with `exec /usr/local/bin/entrypoint.sh: no such file or directory` (Windows) | `entrypoint.sh` was cloned with Windows line endings (CRLF). The repository's `.gitattributes` prevents this for a fresh clone: delete your copy, clone again, then rebuild the image (`docker build --no-cache -t luna-chat ./app`) |
| `auth.json` not found on Windows | Look in `C:\Users\<you>\.codex\`. If the folder has no `auth.json`, Codex may keep your login in the Windows credential store instead of a file: ask the instructor |
| Mount fails or the path looks odd in Git Bash | Use PowerShell or WSL2, or set `MSYS_NO_PATHCONV=1` (see Option 1) |
| `auth_invalid_json` | The file is not valid JSON. Run `codex login` again |
| Chat answers with a login or authorization error | Your ChatGPT login expired or rotated: run `codex login`, then restart the container |
| `port is already allocated` | Something else uses port 3000 (maybe the other option is still running). Stop it, or change the left number: `-p 127.0.0.1:3001:3000` / `"127.0.0.1:3001:3000"` in the compose file |
| The first reply is slow | Normal: Codex starts up on the first message. Later replies are faster |

> Because ChatGPT logins rotate, using the same login in the container and in your normal Codex at the same time
> can occasionally sign one of them out. If that happens, run `codex login` again.

---

## Part B. Deploy the same image on AWS Lambda (Console)

Goal: run this image on **AWS Lambda** using only the web console. You will create one ECR repository, one secret,
one Lambda function (plus the role the console makes for it) and one Function URL. No network, no load balancer, no
firewall rules: that is the point of Lambda.

Replace `<ACCOUNT_ID>` below with your 12-digit AWS account id (top-right menu of the console).
Use one region for everything. The examples use **Asia Pacific (Singapore) `ap-southeast-1`**; if you pick another,
change it in every command.

```
 your computer ──docker push──► ECR (image)
                                  │  "Create function → Container image"
                                  ▼
 browser ──HTTPS──► Function URL ──► Lambda ──► Web Adapter ──► server.js ──► codex ──► OpenAI
                     (public)         │            (localhost:3000)
                                      ├─► Secrets Manager  (your Codex login, read at start)
                                      └─► CloudWatch Logs
```

Time: about 30 minutes. Cost: a few cents (you pay only while a request is running). Menu names in the console move
around between updates; follow the meaning if a label is slightly different.

### What is different from running locally?
The image is the same, with four additions so it also works on Lambda:

| Addition | Why |
|---|---|
| **Lambda Web Adapter** (`/opt/extensions/lambda-adapter`) | Lambda does not run web servers; it runs one function call at a time. The adapter turns each call into an HTTP request to `localhost:3000`, so `server.js` needs no changes. Outside Lambda the file is never started. |
| **`fetch-secret.js`** and `CODEX_AUTH_SECRET_ID` | Your login (`auth.json`, about 4,200 bytes) **cannot be an environment variable on Lambda**: all variables together may not exceed 4,096 bytes. So the container fetches it from Secrets Manager when it starts. |
| **`CHAT_TOKEN`** | A Function URL is public. This password is the only lock, so the server refuses chat calls without `Authorization: Bearer <token>`. |
| `HOME=/tmp` (you set it) | Lambda's filesystem is read-only except `/tmp`, and Codex writes its state under `$HOME/.codex`. |

### Stage 1. Build the image
You already built `luna-chat` in Option 1. For Lambda it must be a **plain** image. Build it again with two extra flags:
```bash
docker build --provenance=false --sbom=false -t luna-chat-lambda ./app
```
Newer Docker adds "attestation" metadata that turns the image into an *index* with several entries, and Lambda
rejects that with *"The image manifest, config or layer media type … is not supported"*. The flags keep it plain.

### Stage 2. Put the image in ECR (AWS's image registry)
**Console: ECR → Private repositories → Create repository.**

| Field | Value |
|---|---|
| Visibility | Private |
| Repository name | `luna-chat-lambda` |
| Tag immutability | **Enabled** (a tag can never be overwritten, so a tag always means one exact image) |
| Scan on push | **Enabled** |

Open the repository → **View push commands** and use the commands it shows. They look like this:
```bash
aws ecr get-login-password --region ap-southeast-1 | docker login --username AWS --password-stdin <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com
docker tag luna-chat-lambda:latest <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com/luna-chat-lambda:v1
docker push <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com/luna-chat-lambda:v1
```
Use the tag **`v1`**, not `latest` (with immutable tags `latest` can only be pushed once, and it is a bad habit anyway).

> **If `docker login` fails** with `error storing credentials ... pass not initialized` (Docker has no
> credential store set up), use a throwaway Docker config folder for the push:
> ```bash
> export DOCKER_CONFIG=$(mktemp -d)
> aws ecr get-login-password --region ap-southeast-1 | docker login --username AWS --password-stdin <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com
> docker tag luna-chat-lambda:latest <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com/luna-chat-lambda:v1
> docker push <ACCOUNT_ID>.dkr.ecr.ap-southeast-1.amazonaws.com/luna-chat-lambda:v1
> rm -rf "$DOCKER_CONFIG"; unset DOCKER_CONFIG
> ```

**Check:** the repository shows image tag `v1` (about 250 MB compressed).

### Stage 3. Store the Codex login in Secrets Manager
**Console: Secrets Manager → Store a new secret.**

1. Secret type: **Other type of secret**.
2. Open the **Plaintext** tab, replace the placeholder with the *entire contents* of `~/.codex/auth.json` (braces
   included). Do not use the key/value tab. Next.
3. Secret name: **`luna-chat-lambda/codex-auth-json`**. Next → Next → **Store**.
4. Open the secret and **copy its ARN** (it ends in a random suffix such as `-AbCdEf`). You need it in stage 4.

The ChatGPT login rotates over time. If the chat later answers with a login error, paste a fresh `auth.json` here
(**Retrieve secret value → Edit**). The function reads the secret each time a new container starts.

### Stage 4. Create the Lambda function
**Console: Lambda → Functions → Create function → Container image.**

| Field | Value |
|---|---|
| Function name | `luna-chat-lambda` |
| Container image URI | **Browse images** → repository `luna-chat-lambda` → tag `v1` |
| Architecture | **x86_64** (match the computer you built on; on an Apple-silicon Mac build with `--platform linux/amd64`, or choose arm64 and rebuild accordingly) |
| Permissions | **Create a new role with basic Lambda permissions** |

**Create function.** The console creates a role named like `luna-chat-lambda-role-xxxxxxxx` that can only write logs.

#### 4a. Let the function read the secret
The function's identity is its **execution role**. Right now it cannot read your secret.

**Configuration → Permissions → click the role name** (opens IAM) → **Add permissions → Create inline policy → JSON**:
```json
{
  "Version": "2012-10-17",
  "Statement": [{
    "Effect": "Allow",
    "Action": "secretsmanager:GetSecretValue",
    "Resource": "<the arn that we copy"
  }]
}
```
Use *your* ARN from stage 3, suffix included. Name the policy `read-codex-secret` → **Create policy**.
This is **least privilege**: the role can read exactly one secret. If you forget it, the logs show
`secret_fetch_failed ... AccessDeniedException`.

#### 4b. General configuration (the defaults will not work)
**Configuration → General configuration → Edit.**

| Field | Value | Why |
|---|---|---|
| Memory | **2048 MB** | Peak use measured by the instructor was about 354 MB, so 1024 MB also works. More memory also means more CPU. Try lowering it later as an experiment. |
| Timeout | **2 min 0 sec** | The default is **3 seconds**. A chat reply takes 5 to 30 seconds, so the default fails every time. |
| Ephemeral storage | 512 MB (default) | |

#### 4c. Environment variables
**Configuration → Environment variables → Edit → Add.**

| Key | Value |
|---|---|
| `HOME` | `/tmp` |
| `CODEX_AUTH_SECRET_ID` | `luna-chat-lambda/codex-auth-json` |
| `CHAT_TOKEN` | a password you choose (long and random: it is the only lock on a public URL) |
| `CODEX_TIMEOUT_MS` | `100000` |

Save. (Not set: `CODEX_MODEL`, the image defaults to `gpt-6-luna`.)

### Stage 5. Test it from the console (no URL needed)
You can try the function before it has any public address. This is also how another Lambda could call it later:
through Lambda's **Invoke** API, not through the internet.

**Lambda → your function → Test tab → Create new event → paste → Test.** Name the event, for example `chat`.
The container expects a *web-style* event (the same shape a Function URL produces), because the Web Adapter turns
it into a normal HTTP request.

**Health check (quick sanity test, no token needed):**
```json
{ "version": "2.0", "rawPath": "/healthz", "rawQueryString": "", "headers": {},
  "requestContext": { "http": { "method": "GET", "path": "/healthz" } }, "isBase64Encoded": false }
```

**Chat test event** (replace `YOUR_CHAT_TOKEN` with the `CHAT_TOKEN` you set in 4c):
```json
{
  "version": "2.0",
  "rawPath": "/api/chat",
  "rawQueryString": "",
  "headers": {
    "content-type": "application/json",
    "authorization": "Bearer YOUR_CHAT_TOKEN"
  },
  "requestContext": { "http": { "method": "POST", "path": "/api/chat" } },
  "body": "{\"messages\":[{\"role\":\"user\",\"content\":\"Say hello in 3 words\"}]}",
  "isBase64Encoded": false
}
```
Both events are in the `test-events/` folder (`health.json` and `chat.json`; the saved chat event has no
`authorization` header, which only works when `CHAT_TOKEN` is not set).

**What the result looks like.** The **Response** panel shows a web-style answer:
```json
{ "statusCode": 200, "headers": { "...": "..." },
  "body": "{\"reply\":\"Hello there, friend!\",\"usage\":{...},\"model\":\"gpt-6-luna\",\"ms\":...}" }
```
The `body` is a **string containing JSON**: the reply and the token counts are inside it. Scroll down to the
**Log output** to see the `REPORT` line with the billed duration.

Things to notice while you test:

* **Errors still count as success.** A broken request returns `"statusCode": 500` *inside* a normal result; Lambda
  itself reports no error. Anything that calls this function must read `statusCode` itself.
* **No `authorization` header, or a wrong one, gives `"statusCode": 401`** with `"Missing or incorrect token."`
  The check happens inside the container, so it protects direct calls as well as the public URL.
* **An event that is not web-shaped** (for example the console's default `{"key1": "value1"}`) returns
  `{"error":"not found"}`. The adapter forwards such events to `/events` on the server, which does not exist.
* The first test after a quiet period is slower (cold start). Run it twice and compare the two `REPORT` lines.

### Stage 6. Give it a public address (Function URL)
**Configuration → Function URL → Create function URL.**

| Field | Value |
|---|---|
| Auth type | **NONE** (the app checks `CHAT_TOKEN` itself; `AWS_IAM` would need signed requests, which a browser cannot make) |
| Invoke mode | BUFFERED (default) |
| CORS | leave off (the page is served by the same function) |

**Save.** Copy the URL: `https://<random>.lambda-url.<region>.on.aws/`.

> **If the URL answers `403 Forbidden`:** open **Configuration → Permissions → Resource-based policy statements**.
> A public URL needs **two** statements for principal `*`: one allowing `lambda:InvokeFunctionUrl`, one allowing
> `lambda:InvokeFunction` with the condition "invoked via function URL". The console normally adds both for you;
> if one is missing, use **Add permissions** to add it.

### Stage 7. Use it
1. Open the Function URL in your browser. The chat page appears.
2. In the right-hand panel, type your `CHAT_TOKEN` into **Access token**.
3. Send a message. The panel shows the token usage for each reply.

Typical timings measured by the instructor on a real function (2048 MB):

| | Time |
|---|---|
| Page, cold start | about 1.7 s (container start-up about 1 s) |
| First chat message after a quiet period | **5 to 30 s**, it varies |
| Next chat messages | about 4 to 5 s |
| Memory used | about 92 MB idle, 354 MB while chatting |

**Why can the first message take up to 30 s?** Lambda loads a container image lazily: it fetches only the parts of
the image that are used, when they are first used. The very first launch of the large Codex program on a machine
that has not loaded it yet is slow (about 14 s in one measurement). After that, the same container answers in a few
seconds. The model's own thinking time is only about 3 to 4 s.

#### Look at the logs
**Monitor tab → View CloudWatch logs → latest log stream.** You should see:
```
{"msg":"auth","source":"Secrets Manager"}
{"msg":"listening","port":3000,"model":"gpt-6-luna"}
{"msg":"chat","model":"gpt-6-luna","ms":...,"usage":{...},"chatNumber":1,"containerUptimeS":...,"phases":{...}}
REPORT RequestId: ...  Duration: ...  Billed Duration: ...  Memory Size: 2048 MB  Max Memory Used: ... MB  Init Duration: ...
```
* `chatNumber: 1` with a small `containerUptimeS` means this request started a brand-new container (a cold start).
* `phases` shows milliseconds since Codex was launched: `thread.started` (Codex is ready), `item.completed` (the
  reply arrived) and `exit`. A big `thread.started` means the slow part was Codex starting, not the model.
* The `REPORT` line is Lambda's bill: you pay for *Billed Duration × memory*. Compare the first and later lines.

#### When it does not work
| What you see | Cause and fix |
|---|---|
| `Task timed out after 3.00 seconds` in the logs | You skipped stage 4b: raise the timeout |
| Chat shows `Missing or incorrect token.` | Token field empty or different from `CHAT_TOKEN` (in a console test event: the `authorization` header, see stage 5) |
| Console test returns `{"error":"not found"}` | The event is not web-shaped: paste one of the events from stage 5 |
| `secret_fetch_failed` · `AccessDeniedException` | Stage 4a: the inline policy is missing, or its ARN is wrong (check the suffix) |
| `secret_fetch_failed` · `ResourceNotFoundException` | `CODEX_AUTH_SECRET_ID` is misspelled, or the secret is in another region |
| Page says `Internal Server Error` | Read the log. Often `HOME` is not `/tmp` (Codex cannot write: *Read-only file system*) |
| Image will not create: *media type … not supported* | You built without `--provenance=false --sbom=false` (stage 1): rebuild and push a new tag |
| `403 Forbidden` on the URL | The two resource-based permission statements (stage 6 note) |
| Chat answers with a login or authorization error | The ChatGPT login rotated: update the secret, then force a cold start (below) |

**To force a cold start** (so new settings or a new secret are picked up): change any environment variable's value and
save, for example set `CODEX_TIMEOUT_MS` to `100001`. Lambda also retires idle containers by itself after a while,
with no fixed time you can rely on.

#### Updating the code
1. Build and push a new tag (`v2`), as in stages 1 and 2.
2. **Lambda → your function → Image tab → Deploy new image** → browse to the new tag → Save.

The Function URL stays the same.

### Stage 8. Clean up
1. **Lambda → the function → Actions → Delete function** (this also removes its Function URL).
2. **IAM → Roles →** delete `luna-chat-lambda-role-…`.
3. **CloudWatch → Log groups →** delete `/aws/lambda/luna-chat-lambda`.
4. **ECR →** delete the repository `luna-chat-lambda`.
5. **Secrets Manager →** delete the secret (it is scheduled for deletion after a minimum of 7 days).

Leaving it up costs about $0.025 a month for the image and $0.40 a month for the secret; the function itself costs
nothing while nobody calls it. But the URL is public, so anyone who learns `CHAT_TOKEN` spends **your** ChatGPT
quota: use a long random token and delete the function when you are done.

---

## What to take away

* **One image, two homes.** The Docker image that runs on your laptop is the one Lambda runs. Only the way the login
  arrives differs: a mounted file locally, a Secrets Manager secret on Lambda.
* **Lambda has no servers and no network to manage**, but it has limits that shaped the design: 4 KB of environment
  variables (so: Secrets Manager), a read-only disk (so: `/tmp`), no memory between requests (so: the **browser
  keeps the conversation** and sends it every time).
* **Cold starts are real.** The first request after a quiet period pays for starting a container and, here, for
  launching a large program. You can see the cost in the `phases` log and in the `REPORT` line.
* **A role is how code gets permissions.** There are no AWS keys anywhere in this setup.
