FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# git et docker-cli ne servent qu'au worker et à la lecture du dernier commit.
RUN apk add --no-cache git docker-cli docker-cli-buildx
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY migrations migrations
COPY package.json .
USER node
CMD ["node", "dist/api.js"]
