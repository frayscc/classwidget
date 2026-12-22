// Phase 04.1: Apple-inspired semantic colour, Classroom First typography.
export const palettes = {
  light: { flipFace: "#17181D", bg: "rgba(255,255,255,0.96)", solid: "#FFFFFF", text: "#17181D", secondary: "#42444E", muted: "#4A4C56", accent: "#075BC8", track: "rgba(0,0,0,0.10)", border: "rgba(255,255,255,0.55)", warning: "#854300", danger: "#B4232D", shadow: "rgba(0,0,0,0.12)" },
  dark: { flipFace: "#323238", bg: "rgba(28,28,32,0.96)", solid: "#1C1C20", text: "#FFFFFF", secondary: "#E1E1E9", muted: "#C9C9D4", accent: "#91C4FF", track: "rgba(255,255,255,0.16)", border: "rgba(255,255,255,0.10)", warning: "#FFD0A1", danger: "#FFB5BC", shadow: "rgba(0,0,0,0.22)" },
};
// Light/dark readable foreground, light/dark full-colour ground, light/dark tint.
import accents from "./accent-palette.json" with { type: "json" };
export const semanticColors = accents;
export type ColorName = keyof typeof semanticColors;
export type Palette = typeof palettes.light & { colorful?: boolean; material?: string; dark?: boolean };
export const surfaceMaterials = {
  light: {
    glass: "linear-gradient(140deg, rgba(255,255,255,0.78), rgba(250,252,255,0.53) 44%, rgba(242,247,255,0.63))",
    rim: "rgba(255,255,255,0.84)", halo: "0 1px 3px rgba(255,255,255,0.88)",
  },
  dark: {
    glass: "linear-gradient(140deg, rgba(54,61,76,0.62), rgba(18,23,35,0.61) 44%, rgba(26,30,45,0.72))",
    rim: "rgba(255,255,255,0.31)", halo: "0 1px 4px rgba(0,0,0,0.86)",
  },
  frost: "blur(24px) saturate(1.24)",
} as const;
export const classroomHeading = (height: number) => height >= 200 ? tokens.type.event : tokens.type.caption;
export const tokens = {
 fontFamily: "Microsoft YaHei UI", lineHeight: 1.22, displayLineHeight: 1.08,
 radius: 24, radiusSmall: 12, radiusBadge: 4, padding: 20, paddingSmall: 16, maxScale: 1.25,
 surfaceInset: 4, blur: 20, ringDiameter: 76, ringGap: 12,
 space: { tight: 4, text: 6, small: 8, group: 12, section: 16, wide: 20 },
 type: { dutyBadge: 15, event: 26, body: 24, status: 28, counterCompact: 40, counter: 52, caption: 20, compactLabel: 20, label: 22, compactTitle: 28, scheduleHeading: 40, date: 36, emphasis: 40, countdown: 56, countdownLarge: 80 },
 weight: { regular: 400, medium: 500, semibold: 600 }, motion: "320ms ease-out", flipHalfMs: 140,
} as const;
