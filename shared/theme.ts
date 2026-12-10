import { useAppearance } from "@vitrine/sdk";
import { palettes } from "./design-tokens";

export function usePalette(settings: () => { theme: string }) {
  const appearance = useAppearance();
  return () => settings().theme === "dark" || (settings().theme !== "light" && appearance().dark) ? palettes.dark : palettes.light;
}
