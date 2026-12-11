import type { Style } from "@vitrine/sdk";
import { tokens } from "./design-tokens";

export function font(px: number, scale: number, weight = 400): Style {
  const size = px * scale;
  return { fontSize: size, fontWeight: weight, lineHeight: tokens.lineHeight,
    letterSpacing: px >= 24 ? -size * 0.018 : 0, whiteSpace: "nowrap" };
}
