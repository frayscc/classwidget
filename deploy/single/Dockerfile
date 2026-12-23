FROM node:24-bookworm-slim AS studio
WORKDIR /project/studio
COPY studio/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY studio/index.html studio/tsconfig.json ./
COPY studio/src/ ./src/
COPY src/ /project/src/
COPY contracts/phase10/timetable-model.* contracts/phase10/countdown-model.* /project/contracts/phase10/
COPY contracts/phase10/scene-model.* /project/contracts/phase10/
RUN VITE_STUDIO_MODE=production VITE_STUDIO_HISTORICAL_CORRECTIONS=1 npm run build && test -s dist/index.html

FROM node:24-bookworm-slim AS api
WORKDIR /project
COPY contracts/phase10/package*.json contracts/phase10/
COPY server/package*.json server/
RUN npm ci --prefix contracts/phase10 --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm ci --prefix server --ignore-scripts --no-audit --no-fund
COPY contracts/phase10/*.d.mts contracts/phase10/
COPY server/src server/src
COPY server/tsconfig.json server/
RUN npm run build --prefix server -- --sourceMap false \
 && cd server && npm pkg delete dependencies.pg \
 && npm prune --omit=dev --ignore-scripts --no-audit --no-fund --offline \
 && test ! -e node_modules/pg \
 && rm dist/cli.js dist/postgres-backend.js dist/migrate.js dist/store.js

FROM node:24-bookworm-slim
ENV NODE_ENV=production CW_DATA_DIR=/app/data CW_STUDIO_DIR=/app/studio CW_LISTEN=0.0.0.0 CW_PORT=8080 TZ=Asia/Shanghai
WORKDIR /app/server
COPY --from=api /project/server/node_modules ./node_modules
COPY --from=api /project/server/dist ./dist
COPY --from=api /project/contracts/phase10/node_modules ../contracts/phase10/node_modules
COPY contracts/phase10/campus.mjs contracts/phase10/mock-import.mjs contracts/phase10/rules.mjs contracts/phase10/validation.mjs contracts/phase10/openapi.json contracts/phase10/events.schema.json ../contracts/phase10/
COPY contracts/phase10/attendance.mjs contracts/phase10/announcements.mjs contracts/phase10/timetable-model.mjs contracts/phase10/countdown-model.mjs ../contracts/phase10/
COPY contracts/phase10/scene-model.mjs ../contracts/phase10/
COPY assets/scenes/christmas.json ../assets/scenes/
COPY src/countdown/ ../src/countdown/
COPY src/schedule/ ../src/schedule/
COPY --from=studio /project/studio/dist/ ../studio/
COPY deploy/single/start.sh /app/start.sh
ENV CW_RELEASES_DIR=/app/releases
RUN mkdir -p /app/releases/windows-x64 && chmod 0555 /app/releases /app/releases/windows-x64
COPY --chmod=0444 release/windows-x64/manifest.json release/windows-x64/ClassWidget-*-Setup.exe /app/releases/windows-x64/
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD ["node","-e","fetch('http://127.0.0.1:8080/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["sh","/app/start.sh"]
