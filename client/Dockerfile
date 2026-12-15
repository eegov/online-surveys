# syntax=docker/dockerfile:1

# Образ клиента: сборка Vite и Caddy, который раздаёт SPA и передаёт /api на сервер.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM caddy:2-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/dist /srv
# Адрес сервера в сети Docker; переопределяется при запуске контейнера.
ENV API_UPSTREAM=server:8080
EXPOSE 80
