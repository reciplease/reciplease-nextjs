FROM node:24-alpine AS build
WORKDIR /app
RUN apk add --no-cache git
COPY package.json yarn.lock ./
RUN yarn install --frozen-lockfile
COPY . .
ARG BACKEND_URL=https://app.reciplease.org
ARG NEXT_PUBLIC_GOOGLE_CLIENT_ID
ARG GITHUB_SHA
ENV NEXT_TELEMETRY_DISABLED=1
RUN yarn run build

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
ENV INTERNAL_APP_URL=http://127.0.0.1:3000
COPY --from=build /app/public ./public
COPY --from=build /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
CMD ["node", "server.js"]
