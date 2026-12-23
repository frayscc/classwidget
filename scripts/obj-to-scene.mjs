// Converts local mesh geometry only. No MTL, texture or referenced files opened.
import {readFileSync, statSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {sceneBytes, validateScene} from "../contracts/phase10/scene-model.mjs";

export function convertObj(source, name, color = "#179178", effect = "sparkle") {
  const vertices = [], faces = [];
  for (const raw of source.split(/\r?\n/)) {
    const [type, ...fields] = raw.split("#", 1)[0].trim().split(/\s+/);
    if (type === "v") {
      const point = fields.slice(0, 3).map(Number);
      if (point.length !== 3 || !point.every(Number.isFinite) || vertices.length >= 4096)
        throw Error("顶点错误或超过 4096 个顶点");
      vertices.push(point);
    }
    if (type === "f") {
      if (fields.length < 3 || faces.length + fields.length - 2 > 4096)
        throw Error("请先在建模软件中减面并三角化，最多 4096 个三角形");
      const polygon = fields.map(f => {
        const n = Number(f.split("/", 1)[0]);
        if (!Number.isInteger(n) || !n) throw Error("面索引错误");
        return n < 0 ? vertices.length+n : n-1;
      });
      for (let i=2; i<polygon.length; i++) faces.push([polygon[0],polygon[i-1],polygon[i]]);
    }
  }
  if (!vertices.length || !faces.length) throw Error("请提供含三角面的 OBJ");
  const center = [0,1,2].map(i => {
    const values = vertices.map(v => v[i]);
    return (Math.min(...values)+Math.max(...values))/2;
  });
  const delta = vertices.map(v => v.map((x,i) => x-center[i]));
  const radius = Math.max(...delta.map(v => Math.hypot(...v)));
  if (!(radius > 0 && Number.isFinite(radius))) throw Error("几何体尺寸无效");
  const object = {shape:"mesh",center:[0,0,0],size:[4.5,4.5,4.5],color,
    vertices:delta.map(v => v.map(x => Number((x/radius).toFixed(6)))),faces};
  return validateScene({version:1,name,effect,objects:[object]});
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [input, output, name, color, effect] = process.argv.slice(2);
  if (!name || !output.endsWith(".json")) throw Error('node scripts/obj-to-scene.mjs input.obj output.json "场景名称" "#179178" sparkle');
  if (statSync(input).size > 8*1024*1024) throw Error("请先精简模型至 8 MiB 以内");
  const data = JSON.stringify(convertObj(readFileSync(input,"utf8"),name,color,effect));
  if (Buffer.byteLength(data)>sceneBytes) throw Error("请先精简模型至 512 KiB 以内");
  writeFileSync(output,data,{flag:"wx"});
  console.log("已导出",output);
}
