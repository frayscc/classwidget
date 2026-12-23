// The same data-only format is checked before Studio preview and on the server.
export const sceneBytes = 512 * 1024;
const sceneFields = new Set(["version", "name", "effect", "objects"]);
const objectFields = new Set(["shape", "center", "size", "color", "yaw", "glow"]);
const meshFields = new Set([...objectFields, "vertices", "faces"]);
const shapes = new Set(["cone", "cylinder", "box", "sphere", "star", "mesh"]);

function fields(value, allowed) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).every(key => allowed.has(key));
}
function vector(value, min, max) {
  return Array.isArray(value) && value.length === 3
    && value.every(n => Number.isFinite(n) && n >= min && n <= max);
}

export function validateScene(value) {
  if (!fields(value, sceneFields) || value.version !== 1)
    throw Error("请选择版本为 1 的 ClassWidget 场景 JSON，文件中不能包含额外字段。");
  const {name, effect, objects} = value;
  if (typeof name !== "string" || !name.trim() || name.trim() !== name
      || [...name].length > 40 || /[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(name))
    throw Error("场景名称应为 1 至 40 个字符，首尾不能含空格。");
  if (!["snow", "sparkle", "none"].includes(effect))
    throw Error("effect 仅支持 snow、sparkle 或 none。");
  if (!Array.isArray(objects) || !objects.length || objects.length > 512)
    throw Error("每个场景需包含 1 至 512 个物体。");
  let points = 0, triangles = 0;
  for (const [index, obj] of objects.entries()) {
    const problem = reason => { throw Error("第 " + (index + 1) + " 个物体" + reason); };
    if (!fields(obj, obj?.shape === "mesh" ? meshFields : objectFields) || !shapes.has(obj.shape))
      problem("的形状或字段不受支持。");
    if (!vector(obj.center, -10, 10) || !vector(obj.size, 0.001, 20))
      problem("的位置或尺寸超出范围。");
    if (typeof obj.color !== "string" || !/^#[0-9a-f]{6}$/i.test(obj.color))
      problem("的颜色请使用六位十六进制色值。");
    if (("yaw" in obj && (!Number.isFinite(obj.yaw) || Math.abs(obj.yaw) > 360))
        || ("glow" in obj && typeof obj.glow !== "boolean"))
      problem("的旋转角度或发光选项无效。");
    if (obj.shape !== "mesh") continue;
    const {vertices, faces} = obj;
    if (!Array.isArray(vertices) || vertices.length < 3 || !Array.isArray(faces) || !faces.length)
      problem("的网格至少需要三个顶点和一个三角形。");
    points += vertices.length;
    triangles += faces.length;
    if (points > 4096 || triangles > 4096)
      throw Error("场景中网格顶点和三角形总数各不能超过 4096。");
    if (!vertices.every(v => vector(v, -1, 1))
        || !faces.every(f => vector(f, 0, vertices.length - 1)
          && f.every(Number.isInteger) && new Set(f).size === 3))
      problem("的顶点坐标或三角形索引无效。");
  }
  return value;
}
