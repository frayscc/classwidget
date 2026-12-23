FROM node:24-bookworm-slim AS dependencies
WORKDIR /opt/classwidget
COPY contracts/phase10/package*.json contracts/phase10/
COPY server/package*.json server/
RUN npm ci --prefix contracts/phase10 --omit=dev --ignore-scripts && npm ci --prefix server --ignore-scripts

FROM dependencies AS build
COPY contracts/phase10/*.d.mts contracts/phase10/
COPY server/src server/src
COPY server/tsconfig.json server/
RUN npm run build --prefix server -- --sourceMap false && npm prune --prefix server --omit=dev --ignore-scripts

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /opt/classwidget/server
COPY --from=build /opt/classwidget/server/node_modules ./node_modules
COPY --from=build /opt/classwidget/server/dist ./dist
COPY --from=build /opt/classwidget/contracts/phase10/node_modules ../contracts/phase10/node_modules
COPY contracts/phase10/campus.mjs contracts/phase10/mock-import.mjs contracts/phase10/rules.mjs contracts/phase10/validation.mjs contracts/phase10/openapi.json contracts/phase10/events.schema.json ../contracts/phase10/
COPY contracts/phase10/attendance.mjs contracts/phase10/announcements.mjs contracts/phase10/timetable-model.mjs contracts/phase10/countdown-model.mjs ../contracts/phase10/
COPY contracts/phase10/scene-model.mjs ../contracts/phase10/
COPY src/countdown/ ../src/countdown/
COPY src/schedule/ ../src/schedule/
COPY server/migrations ./migrations
USER node
EXPOSE 4100
CMD ["node","dist/main.js"]
