import type { Style } from "@vitrine/sdk";
import { tokens, surfaceMaterials, type Palette } from "./design-tokens";

/** Leave room inside the native window for the soft shadow. */
export function surface(p: Palette, width: number, height: number): Style {
  const tone = p.dark ? surfaceMaterials.dark : surfaceMaterials.light;
  const clear = p.material === "transparent", glass = p.material === "glass";
  return {
    width: width - tokens.surfaceInset * 2, height: height - tokens.surfaceInset * 2,
    margin: tokens.surfaceInset,
    background: clear ? "transparent" : glass ? tone.glass : p.bg,
    backdropFilter: clear ? undefined : glass ? surfaceMaterials.frost : `blur(${tokens.blur}px) saturate(1.08)`,
    borderRadius: tokens.radius, border: `1px solid ${clear ? "transparent" : glass ? tone.rim : p.border}`,
    textShadow: clear ? tone.halo : undefined,
    boxShadow: clear ? undefined : `0 2px 6px ${p.shadow}`, fontFamily: tokens.fontFamily, color: p.text,
  };
}
