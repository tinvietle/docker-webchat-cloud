#!/bin/sh
# Prepares Codex credentials, then starts the app.
# Sources, first match wins:
#   1. CODEX_AUTH_JSON       contents of auth.json, injected as an environment variable (ECS, from Secrets Manager)
#   2. CODEX_AUTH_SECRET_ID  name or ARN of a Secrets Manager secret holding auth.json; fetched here with
#                            whatever AWS identity the platform gives the container (Lambda, EC2, ECS)
#   3. /run/secrets/codex-auth.json  file mounted by docker compose (local)
# The credential is copied into the container's own ~/.codex so Codex can refresh
# tokens there without touching the source. It disappears when the container stops.
# HOME must be writable: /home/app by default, /tmp on Lambda (set HOME=/tmp there).
set -eu

DEST="$HOME/.codex/auth.json"
mkdir -p "$HOME/.codex"

if [ -n "${CODEX_AUTH_JSON:-}" ]; then
  umask 077
  printf '%s' "$CODEX_AUTH_JSON" > "$DEST"
  unset CODEX_AUTH_JSON            # don't leave the secret in the process environment
  echo '{"msg":"auth","source":"CODEX_AUTH_JSON"}'
elif [ -n "${CODEX_AUTH_SECRET_ID:-}" ]; then
  umask 077
  # fetch-secret.js prints the error itself (class and message, never the secret) and exits non-zero,
  # which stops this script because of `set -e`.
  node /app/fetch-secret.js > "$DEST"
  echo '{"msg":"auth","source":"Secrets Manager"}'
elif [ -f /run/secrets/codex-auth.json ]; then
  umask 077
  cp /run/secrets/codex-auth.json "$DEST"
  echo '{"msg":"auth","source":"mounted file"}'
else
  echo '{"msg":"auth_missing","hint":"set CODEX_AUTH_JSON or CODEX_AUTH_SECRET_ID, or mount /run/secrets/codex-auth.json"}' >&2
  exit 1
fi

# Fail fast if the file is not valid JSON.
node -e "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'))" "$DEST" \
  || { echo '{"msg":"auth_invalid_json"}' >&2; exit 1; }

exec "$@"
