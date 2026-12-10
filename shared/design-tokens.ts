// Source of truth extracted verbatim from the accepted School Calendar.
export const palettes = {
  light: { bg: "#F5F6F2", text: "#27352F", secondary: "#67756E", accent: "#6E9282", track: "#DFE5DF", border: "rgba(255,255,255,0.65)", warning: "#89613F" },
  dark: { bg: "#242D29", text: "#EDF1EB", secondary: "#ACB9AF", accent: "#9CBAA7", track: "#3D4A42", border: "rgba(255,255,255,0.07)", warning: "#DDC09D" },
};
export const tokens = {
  fontFamily: "Microsoft YaHei UI", lineHeight: 1.3,
  radius: 22, padding: 22, paddingSmall: 16, maxScale: 1.7,
  space: { tight: 3, text: 6, small: 8, group: 12, section: 16 },
  type: { caption: 12, compactLabel: 13, label: 14, scheduleHeading: 24, date: 28, emphasis: 32, countdown: 44, countdownLarge: 60 },
  weight: { regular: 400, medium: 500, semibold: 600 },
  motion: "420ms ease",
} as const;
