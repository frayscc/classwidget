import assert from "node:assert/strict";
import SwaggerParser from "@apidevtools/swagger-parser";
import {openapi, routes, eventsSchema, validator, validateEvent, validateDocument} from "./validation.mjs";
import {readFileSync} from "node:fs";

await SwaggerParser.validate(structuredClone(openapi));
const ids = new Set();
for (const {operation, request} of routes) {
  assert(!ids.has(operation.operationId), operation.operationId);
  ids.add(operation.operationId);
  if (request) validator(request);
  for (const item of operation.parameters ?? []) validator(item.schema);
  for (const response of Object.values(operation.responses)) {
    if (response.content) validator(response.content["application/json"].schema);
  }
}
for (const name of Object.keys(openapi.components.schemas)) validateDocument(name);
for (const name of Object.keys(eventsSchema.$defs)) assert(validateEvent(name));
const examples = JSON.parse(readFileSync(new URL("./fixtures/examples.json", import.meta.url)));
for (const entry of examples) {
  const check = entry.event ? validateEvent(entry.event) : validateDocument(entry.schema);
  assert(check(entry.value), JSON.stringify({entry, errors:check.errors}));
}
console.log(`OpenAPI ${openapi.openapi}, ${ids.size} REST operations, ${Object.keys(eventsSchema.$defs).length} WS messages, ${examples.length} valid examples`);
