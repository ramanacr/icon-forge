# syntax=docker/dockerfile:1.7
# Web container (DO "Web container"). Build from the repository root:  docker build -f deploy/web/Dockerfile -t iconforge-web .
# Base images are pinned by digest (tag kept for readers); bump both together via Dependabot/renovate review.
FROM node:24-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
WORKDIR /src
ENV CI=true
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile \
 && pnpm --filter @iconforge/web build \
 && node scripts/check-web-budgets.mjs dist/web/browser

# nginxinc/nginx-unprivileged 1.30-alpine: non-root (uid 101), listens on 8080, no shell-dependent entrypoint at runtime.
FROM nginxinc/nginx-unprivileged:1.30-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03
# The pinned base is rebuilt rarely; apply fixed Alpine package updates (nginx, musl, libxml2, ...) so the image passes the
# CRITICAL/HIGH scan with fixes available. Done as root, then back to the unprivileged user.
USER root
# nginx is held at the base's exact version by apk's world constraint, so name it explicitly to take the fixed release.
RUN apk upgrade --no-cache && apk add --no-cache "nginx>=1.30.7" && nginx -v
COPY --from=build --chown=101:101 /src/dist/web/browser /usr/share/nginx/html
COPY deploy/web/nginx.conf /etc/nginx/nginx.conf
USER 101
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
# Run with:  docker run --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges -p 8080:8080 iconforge-web
CMD ["nginx", "-g", "daemon off;"]
