FROM node:20-alpine
WORKDIR /app
COPY package.json .
RUN npm install --production
COPY server.js .
COPY antinet_routes.js .
COPY antinet_seed_data.js .
COPY seed_antinet.js .
COPY rpos_routes.js .
COPY rpos_chat.js .
EXPOSE 3000
CMD ["node", "server.js"]
