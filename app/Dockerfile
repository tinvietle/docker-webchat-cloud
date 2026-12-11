# syntax=docker/dockerfile:1
# One image, three homes: Lambda, EC2 and ECS all run exactly this.
FROM node:24-slim

# Lambda Web Adapter: lets this ordinary web server run on AWS Lambda unchanged. On Lambda it turns each
# invocation into an HTTP request to localhost:3000. Anywhere else (EC2, ECS, your laptop) the file is
# never started, so it does nothing. Pinned to an exact version.
COPY --from=public.ecr.aws/awsguru/aws-lambda-adapter:1.1.0 /lambda-adapter /opt/extensions/lambda-adapter

# Codex is a native binary and uses the system CA store (node:slim ships none).
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Pin the CLI version: reproducible builds, no surprise upgrades.
RUN npm install -g @openai/codex@0.169.0 && npm cache clean --force

WORKDIR /app
# Dependencies first, so editing server.js does not reinstall them (layer caching).
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js fetch-secret.js ./
COPY public ./public
COPY --chmod=755 entrypoint.sh /usr/local/bin/entrypoint.sh

# Non-root user. HOME must be writable: codex keeps its state in ~/.codex.
# (Lambda ignores USER and runs as its own user; there HOME is set to /tmp instead.)
RUN useradd --create-home --uid 10001 app && mkdir -p /home/app/.codex && chown -R app /home/app
USER app
ENV NODE_ENV=production PORT=3000 HOME=/home/app

# Settings for the Lambda Web Adapter (ignored elsewhere). It waits until /healthz answers before
# serving the first request, and keeps waiting past Lambda's 10 s init limit if the secret is slow.
ENV AWS_LWA_PORT=3000 AWS_LWA_READINESS_CHECK_PATH=/healthz AWS_LWA_ASYNC_INIT=true

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["node", "server.js"]
