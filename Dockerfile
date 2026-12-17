# Container for Google Cloud Run
FROM node:24-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY server ./server
COPY shared ./shared
COPY public ./public
USER node
EXPOSE 8080
CMD ["node", "server/index.js"]
