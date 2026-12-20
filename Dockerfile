FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npx playwright-core install --with-deps chromium
COPY . .
ENV PORT=10000
EXPOSE 10000
CMD ["node", "server.js"]
