import { palettes, semanticColors, type ColorName } from "./design-tokens.ts";

export function resolvePalette(dark: boolean, color: ColorName = "blue", material = "neutral") {
 const base = dark ? palettes.dark : palettes.light;
 const c = semanticColors[color] ?? semanticColors.blue;
 const colorful = material === "colorful";
 return { ...base, colorful, material, dark,
   iconFace: c[2], iconText: palettes.light.solid, iconBack: c[1],
   flipFace: dark ? base.flipFace : colorful ? palettes.light.solid : c[2],
   flipDigit: dark ? c[1] : colorful ? c[2] : palettes.light.solid,
   accent: colorful ? "#FFFFFF" : c[dark ? 1 : 0],
   bg: colorful ? c[dark ? 3 : 2] : material === "tinted" ? c[dark ? 5 : 4] : base.bg,
   text: colorful ? "#FFFFFF" : base.text, secondary: colorful ? "#FFFFFF" : base.secondary,
   muted: colorful ? "#FFFFFF" : base.muted, warning: colorful ? "#FFFFFF" : base.warning,
   track: colorful ? "rgba(0,0,0,0.12)" : base.track,
   chipAccentBg: colorful ? "#FFFFFF" : c[dark ? 1 : 0],
   chipAccentFg: colorful ? c[dark ? 3 : 2] : (dark ? "#1C1C20" : "#FFFFFF") };
}
