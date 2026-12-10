import type { Style } from "@vitrine/sdk";
import { tokens } from "./design-tokens";

export function font(px: number, scale: number, weight = 400): Style {
  return { fontSize: px * scale, fontWeight: weight, lineHeight: tokens.lineHeight, whiteSpace: "nowrap" };
}
