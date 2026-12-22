import fs from "node:fs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

export const openapi = JSON.parse(fs.readFileSync(new URL("./openapi.json", import.meta.url)));
export const eventsSchema = JSON.parse(fs.readFileSync(new URL("./events.schema.json", import.meta.url)));
const namespace = "https://classwidget.invalid/openapi";
const ajv = new Ajv2020({strict:false, allErrors:true});
addFormats(ajv);
ajv.addSchema({$id:namespace, components:openapi.components});
ajv.addSchema(eventsSchema);
const validators = new Map();
export function validator(schema) {
  if (!validators.has(schema)) {
    const copy = structuredClone(schema);
    function qualify(node) {
      if (!node || typeof node !== "object") return;
      if (node.$ref?.startsWith("#/components/")) node.$ref = namespace + node.$ref;
      for (const value of Object.values(node)) qualify(value);
    }
    qualify(copy);
    validators.set(schema, ajv.compile(copy));
  }
  return validators.get(schema);
}
export const validateEvent = name => ajv.getSchema(eventsSchema.$id + "#/$defs/" + name);
export const validateDocument = name => validator(openapi.components.schemas[name]);
export const routes = Object.entries(openapi.paths).flatMap(([path, methods]) => Object.entries(methods)
  .map(([method, operation]) => {
    const keys = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
    const pattern = new RegExp("^/api/v1" + path.replace(/\{\w+\}/g, "([^/]+)") + "$");
    const request = operation.requestBody?.content["application/json"].schema;
    return {method:method.toUpperCase(), pattern, keys, operation, request};
  }));
