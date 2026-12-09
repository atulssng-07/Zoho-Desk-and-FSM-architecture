# --- Build: compile the server (TypeScript) and the React screens ---
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

# --- Run: only what production needs ---
FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /app/dist ./dist
COPY drizzle ./drizzle
USER node
EXPOSE 3000
# Apply any new database migrations, then start
CMD ["sh", "-c", "node dist/server/src/scripts/migrate.js && node dist/server/src/server.js"]
