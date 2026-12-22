# Build context MUST be the repository root so both agent/ and extension/ are included:
#   cd <repo-root> && apify push -f agent/apify
# (or see agent/apify/README.md for the one-command deploy script).
FROM node:22-bookworm

ENV DEBIAN_FRONTEND=noninteractive
WORKDIR /app

COPY agent/package.json agent/package-lock.json /app/agent/
RUN apt-get update \
  && apt-get install -y --no-install-recommends xvfb \
  && rm -rf /var/lib/apt/lists/* \
  && cd /app/agent \
  && npm ci --omit=dev \
  && npx playwright-core install --with-deps chromium \
  && mkdir -p /app/agent/apify \
  && cd /app/agent/apify \
  && echo '{"type":"module"}' > package.json \
  && npm install --no-save apify

COPY agent/ /app/agent/
COPY extension/ /app/extension/

ENV NODE_ENV=production
CMD ["node", "/app/agent/apify/main.js"]
