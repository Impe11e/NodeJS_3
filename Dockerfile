FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/grades/package.json ./packages/grades/
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY packages/grades/tsconfig.json ./packages/grades/
COPY packages/grades/src ./packages/grades/src
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
COPY packages/grades/package.json ./packages/grades/
RUN npm ci --omit=dev --ignore-scripts
COPY --from=build /app/packages/grades/dist ./packages/grades/dist
COPY --from=build /app/dist ./dist
COPY db ./db
ARG GIT_COMMIT_SHA=unknown
ENV GIT_COMMIT_SHA=$GIT_COMMIT_SHA
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:${PORT:-3000}/health || exit 1
CMD ["node", "dist/server.js"]
