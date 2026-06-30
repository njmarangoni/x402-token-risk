# ── Build stage: compile TypeScript → dist ──────────────────────────
FROM node:22-slim AS build
WORKDIR /app

# Install ALL deps (incl. dev) for the build.
COPY package*.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ── Runtime stage: production deps + compiled output only ───────────
FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Only production dependencies in the final image.
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist

# Run as the built-in non-root user for safety.
USER node

# x402 default port; override with PORT env if your host injects one.
ENV PORT=4021
EXPOSE 4021

CMD ["node", "dist/index.js"]
