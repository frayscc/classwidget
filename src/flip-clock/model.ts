import { tokens } from "../../shared/design-tokens.ts";

export function parts(now: Date, seconds: boolean) {
  const fields = [now.getHours(), now.getMinutes()];
  if (seconds) fields.push(now.getSeconds());
  return fields.map(n => String(n).padStart(2, "0"));
}

export function clockLayout(width: number, height: number, seconds: boolean) {
  const n = seconds ? 3 : 2;
  const separator = Math.max(tokens.space.section, Math.floor(width / (n * 6)));
  const w = Math.floor((width - (n - 1) * separator) / n);
  // Even height keeps both leaves aligned with the same physical hinge.
  const h = 2 * Math.floor(Math.min(height, w) / 2);
  const digit = Math.max(tokens.type.caption, Math.floor(Math.min(w / 1.42, h / 1.16)));
  return { w, h, digit, separator, dot: Math.max(tokens.space.text, Math.floor(digit / 11)) };
}
