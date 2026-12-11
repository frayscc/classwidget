// Phase 04.1: Apple-inspired semantic colour, Classroom First typography.
export const palettes = {
  light: { bg: "rgba(255,255,255,0.96)", solid: "#FFFFFF", text: "#17181D", secondary: "#42444E", muted: "#4A4C56", accent: "#075BC8", track: "rgba(0,0,0,0.10)", border: "rgba(255,255,255,0.55)", warning: "#854300", danger: "#B4232D", shadow: "rgba(0,0,0,0.12)" },
  dark: { bg: "rgba(28,28,32,0.96)", solid: "#1C1C20", text: "#FFFFFF", secondary: "#E1E1E9", muted: "#C9C9D4", accent: "#91C4FF", track: "rgba(255,255,255,0.16)", border: "rgba(255,255,255,0.10)", warning: "#FFD0A1", danger: "#FFB5BC", shadow: "rgba(0,0,0,0.22)" },
};
// Light/dark readable foreground, light/dark full-colour ground, light/dark tint.
export const semanticColors = {
 red: ["#B92231", "#FFACB5", "#B52231", "#771B2B", "#FFF0F1", "#321F25"],
 blue: ["#075BC8", "#91C4FF", "#0755B7", "#153E73", "#EDF5FF", "#1B293C"],
 orange: ["#924D00", "#FFD09A", "#8F4700", "#663A17", "#FFF4E6", "#33281D"],
 yellow: ["#795C00", "#FFE187", "#775900", "#59491C", "#FFF9DF", "#302D1E"],
 green: ["#166638", "#9AE5B1", "#146335", "#1A4A2C", "#EDF9F0", "#1C3024"],
 teal: ["#00667B", "#9AE3F5", "#006377", "#174754", "#E9F9FC", "#1B3036"],
 indigo: ["#4E3CC1", "#C2B7FF", "#4D3ABB", "#37306F", "#F3F0FF", "#28233D"],
 purple: ["#8334A7", "#E6B4FF", "#7E319F", "#542466", "#FBF0FF", "#322238"],
 pink: ["#B4235C", "#FFB3D0", "#AD2257", "#70203F", "#FFF0F6", "#361F2B"],
} as const;
export type ColorName = keyof typeof semanticColors;
export type Palette = typeof palettes.light & { colorful?: boolean };
export const tokens = {
 fontFamily: "Microsoft YaHei UI", lineHeight: 1.22, displayLineHeight: 1.08,
 radius: 24, radiusSmall: 12, padding: 20, paddingSmall: 16, maxScale: 1.25,
 surfaceInset: 4, blur: 20, ringDiameter: 76, ringGap: 12,
 space: { tight: 4, text: 6, small: 8, group: 12, section: 16, wide: 20 },
 type: { event: 26, body: 24, status: 28, counterCompact: 40, counter: 52, caption: 20, compactLabel: 20, label: 22, compactTitle: 28, scheduleHeading: 40, date: 36, emphasis: 40, countdown: 56, countdownLarge: 80 },
 weight: { regular: 400, medium: 500, semibold: 600 }, motion: "320ms ease-out",
} as const;
