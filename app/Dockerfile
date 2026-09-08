# syntax=docker/dockerfile:1
#
# TXST Speedtest Portal - Application / API service (TypeScript + Fastify).
#
# Multi-stage build:
#   1. deps  - install ALL dependencies (incl. devDependencies) from the lockfile.
#   2. build - compile TypeScript to dist/ via `npm run build` (tsc).
#   3. prod-deps - install production-only dependencies for a slim runtime.
#   4. runtime - slim image that runs `node dist/server.js` as a non-root user.
#
# Config policy (Req 7.3): NOTHING is baked into the image. All runtime
# configuration (PORT, HOST, DB_* connection params, ENTRA_* auth, branding,
# session secret, etc.) is read from environment variables at container start.
# No .env file is ever copied in (also enforced by .dockerignore). This is a
# Node service, so no PHP/pdo/pgsql extensions are needed here.

# Pin a specific Node LTS (satisfies engines: node >=20) on the slim Debian base.
ARG NODE_VERSION=22-slim

# ---- Stage 1: install all dependencies (for building) --------------------------
FROM node:${NODE_VERSION} AS deps
WORKDIR /app

# Copy only manifests first so dependency install is cached independently of src.
COPY package.json package-lock.json ./

# Deterministic install from the lockfile, including devDependencies (tsc).
RUN npm ci

# ---- Stage 2: compile TypeScript -> dist/ --------------------------------------
FROM node:${NODE_VERSION} AS build
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src

# Produce dist/ (entry: dist/server.js). No config is compiled in.
RUN npm run build

# ---- Stage 3: production-only dependencies -------------------------------------
FROM node:${NODE_VERSION} AS prod-deps
WORKDIR /app

COPY package.json package-lock.json ./

# Only runtime deps end up in the final image (no tsc, vitest, playwright, etc.).
RUN npm ci --omit=dev

# ---- Stage 4: slim runtime -----------------------------------------------------
FROM node:${NODE_VERSION} AS runtime
WORKDIR /app

# The service reads its port from PORT; document the default (matches server.ts).
ENV NODE_ENV=production
ENV PORT=3000

# Production dependencies and compiled output.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

# Static assets served by the app: the modern UI (public/app) and the patched
# LibreSpeed client engine (public/engine). These are code/assets, not config.
COPY public ./public

# package.json is needed for "type":"module" resolution and metadata.
COPY package.json ./

# Run as the built-in unprivileged `node` user (never root). Ensure it owns the
# application directory so any runtime-created files are writable.
RUN chown -R node:node /app
USER node

# Document the port the service listens on (overridable via PORT at runtime).
EXPOSE 3000

# OCI metadata.
LABEL org.opencontainers.image.title="TXST Speedtest Portal - App Service"
LABEL org.opencontainers.image.description="TypeScript/Fastify application and API service for the TXST Speedtest Portal (extends LibreSpeed)."
LABEL org.opencontainers.image.licenses="LGPL-3.0-or-later"

# Start the compiled server. All configuration is supplied via environment
# variables at runtime; graceful-shutdown wiring is added in a later task.
CMD ["node", "dist/server.js"]
