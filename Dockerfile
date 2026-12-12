FROM node:20-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund

FROM node:20-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

FROM node:20-bookworm-slim AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
# better-sqlite3 is already compiled in node_modules; no build tools are needed at runtime.
RUN chown node:node /app && mkdir -p /var/data && chown node:node /var/data
COPY --from=builder --chown=node:node /app ./
USER node
EXPOSE 3000
ENV PORT=3000
CMD ["npm", "run", "start"]
