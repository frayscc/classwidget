import type { Style } from "@vitrine/sdk";
import { tokens, type Palette } from "./design-tokens";

/** Leave room inside the native window for the soft shadow. */
export function surface(p: Palette, width: number, height: number): Style {
  return {
    width: width - tokens.surfaceInset * 2, height: height - tokens.surfaceInset * 2,
    margin: tokens.surfaceInset, background: p.bg,
    backdropFilter: `blur(${tokens.blur}px) saturate(1.08)`,
    borderRadius: tokens.radius, border: `1px solid ${p.border}`,
    boxShadow: `0 2px 6px ${p.shadow}`, fontFamily: tokens.fontFamily, color: p.text,
  };
}
