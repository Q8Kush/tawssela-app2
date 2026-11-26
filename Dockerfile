FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY web ./web
COPY scripts ./scripts
ENV NODE_ENV=production PORT=8080 DATA_DIR=/app/data
EXPOSE 8080
RUN mkdir -p /app/data
CMD ["node", "--disable-warning=ExperimentalWarning", "server/index.js"]
