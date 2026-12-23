export type Vec3 = [number, number, number];
export type SceneObject = {
  center: Vec3;
  size: Vec3;
  color: string;
  yaw?: number;
  glow?: boolean;
} & ({shape: "cone" | "cylinder" | "box" | "sphere" | "star"}
  | {shape: "mesh"; vertices: Vec3[]; faces: Vec3[]});
export type Scene = {
  version: 1;
  name: string;
  effect: "snow" | "sparkle" | "none";
  objects: SceneObject[];
};
export type SceneEntry = {id: string; name: string; sha256: string; size: number};
export const sceneBytes: number;
export function validateScene(value: unknown): Scene;
