# syntax=docker/dockerfile:1
# Couchpilot web dashboard for DB_MODE=remote: a static SPA served by an unprivileged nginx. The browser talks to the
# remote Supabase project directly; nothing here runs a database. (DB_MODE=local: use `uv run couchpilot serve`.)

# ---- build ----------------------------------------------------------------------------------------------------------
FROM node:22-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY . .

# Public values only, written to dist/couchpilot.json (the page reads it at start). Never a secret/service_role key:
# the build refuses one. Same names as the repo's .env.
ARG DB_MODE=remote
ARG USER_EMAIL=""
ARG SUPABASE_URL=""
ARG SUPABASE_PUBLISHABLE_KEY=""
RUN case "$DB_MODE" in local|sqlite) \
      echo "DB_MODE=$DB_MODE: the local database lives on your machine. Run 'uv run couchpilot serve' instead of Docker." >&2; exit 1;; \
    esac
ENV DB_MODE=$DB_MODE \
    USER_EMAIL=$USER_EMAIL \
    SUPABASE_URL=$SUPABASE_URL \
    SUPABASE_PUBLISHABLE_KEY=$SUPABASE_PUBLISHABLE_KEY

RUN npm run build

# The CSP's connect-src names the exact Supabase origin (no *.supabase.co). The host is validated before it goes into
# the nginx config, so a crafted SUPABASE_URL cannot inject directives.
RUN set -eu; connect=""; \
    if [ -n "$SUPABASE_URL" ]; then \
      host=$(printf '%s' "$SUPABASE_URL" | sed -n 's#^https://\([A-Za-z0-9.-]*\(:[0-9]\{1,5\}\)\{0,1\}\)/\{0,1\}$#\1#p'); \
      if [ -z "$host" ]; then echo "SUPABASE_URL must be https://<host>[:port] with no path: $SUPABASE_URL" >&2; exit 1; fi; \
      connect="https://$host wss://$host "; \
    fi; \
    sed "s#__SUPABASE_CONNECT__#$connect#" security-headers.conf > /app/security-headers.rendered.conf; \
    ! grep -q '__SUPABASE_CONNECT__' /app/security-headers.rendered.conf

# ---- serve ----------------------------------------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.28-alpine AS serve

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/security-headers.rendered.conf /etc/nginx/security-headers.conf
COPY --from=build /app/dist /usr/share/nginx/html

USER nginx
EXPOSE 8888
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8888/healthz || exit 1
