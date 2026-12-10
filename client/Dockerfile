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

# ---- serve ----------------------------------------------------------------------------------------------------------
FROM nginxinc/nginx-unprivileged:1.28-alpine AS serve

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

USER nginx
EXPOSE 8888
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8888/healthz || exit 1
