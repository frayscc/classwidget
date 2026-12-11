import { useAppearance } from "@vitrine/sdk";
import { semanticColors, type ColorName } from "./design-tokens";
import { resolvePalette } from "./colors";

export function usePalette(settings: () => { theme: string; color?: string; material?: string }, role: ColorName = "blue") {
 const appearance = useAppearance();
 return () => {
  const s = settings();
  const color = Object.prototype.hasOwnProperty.call(semanticColors, s.color ?? "") ? s.color as ColorName : role;
  return resolvePalette(s.theme === "dark" || (s.theme !== "light" && appearance().dark), color, s.material);
 };
}
