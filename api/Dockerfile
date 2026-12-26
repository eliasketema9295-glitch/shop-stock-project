FROM node:26-alpine

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY tsconfig.json drizzle.config.ts ./
COPY src ./src
COPY drizzle ./drizzle

RUN npm run build

EXPOSE 3000

CMD ["sh", "-c", "npx drizzle-kit migrate && node dist/server.js"]