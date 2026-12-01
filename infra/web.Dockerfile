# Website image: builds the frontend and serves it with Caddy, which also
# terminates HTTPS and forwards /api to the backend (Phase 6.7 step 7.4).
# Build from the repository root: docker build -f infra/web.Dockerfile .
FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM caddy:2.10-alpine
COPY infra/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/dist /srv
