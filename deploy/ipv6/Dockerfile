FROM node:24.22.2-bookworm-slim@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY next.config.ts tsconfig.json postcss.config.mjs ./
COPY public ./public
COPY src ./src
ARG NEXT_PUBLIC_IMAGE_STORAGE_MODE=fs
ENV NEXT_TELEMETRY_DISABLED=1 OPENAPI_STANDALONE=1 NEXT_PUBLIC_IMAGE_STORAGE_MODE=$NEXT_PUBLIC_IMAGE_STORAGE_MODE
RUN npm run build

FROM node:24.22.2-bookworm-slim@sha256:c0a93797ee78814ae6d32fcca2561fdbbe423149c3f5389aad32d86e9fd85bd4
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=127.0.0.1 PORT=3100 MALLOC_ARENA_MAX=2
COPY --from=build /app/.next/standalone ./
COPY --from=build /app/.next/static ./.next/static
COPY --from=build /app/public ./public
COPY LICENSE ./
RUN mkdir .local generated-images && chown node:node .local generated-images && chmod 700 .local generated-images
USER node
CMD ["node", "server.js"]
