FROM node:22-slim AS frontend
WORKDIR /web
RUN npm install --global pnpm@10.34.3
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
ENV VITE_DESIGN_REVIEW=0
RUN pnpm build

FROM nginx:1.29-alpine
ARG DONUT_REVISION
COPY deploy/gateway/nginx.conf /etc/nginx/nginx.conf
COPY --from=frontend /web/dist /usr/share/nginx/html
RUN test -n "$DONUT_REVISION" \
    && printf '%s\n' "$DONUT_REVISION" > /usr/share/nginx/html/version.txt \
    && chown -R nginx:nginx /usr/share/nginx/html
USER nginx
EXPOSE 8080
ENTRYPOINT ["nginx"]
CMD ["-g", "daemon off;"]
