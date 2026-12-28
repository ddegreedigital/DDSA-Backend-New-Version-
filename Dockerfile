# DDSA backend image. Small, production-lean; the entrypoint waits for the DB,
# migrates, seeds if empty, then starts the API.
FROM node:20-alpine

WORKDIR /app

# Install deps first for layer caching. Use npm ci when a lockfile exists.
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --omit=dev; else npm install --omit=dev; fi

# App source
COPY . .

# Postgres client (pg_isready) for the readiness wait in the entrypoint.
RUN apk add --no-cache postgresql-client

ENV NODE_ENV=production PORT=4000
EXPOSE 4000

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["npm", "start"]
