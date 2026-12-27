# syntax=docker/dockerfile:1
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG PUBLIC_CDN_URL=https://cdn.irk.name
ARG PUBLIC_YANDEX_VERIFICATION=
ARG PUBLIC_GOOGLE_SITE_VERIFICATION=
ARG PUBLIC_PAID_BIO_ENABLED=false
ENV PUBLIC_CDN_URL=$PUBLIC_CDN_URL PUBLIC_YANDEX_VERIFICATION=$PUBLIC_YANDEX_VERIFICATION PUBLIC_GOOGLE_SITE_VERIFICATION=$PUBLIC_GOOGLE_SITE_VERIFICATION PUBLIC_PAID_BIO_ENABLED=$PUBLIC_PAID_BIO_ENABLED
RUN npm run build

FROM nginx:1.27-alpine
COPY deploy/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/healthz || exit 1
