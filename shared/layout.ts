import { tokens } from "./design-tokens";

export const contentScale = (scale: number) => Math.min(tokens.maxScale, scale);
export const cardPadding = (compact: boolean) => compact ? tokens.paddingSmall : tokens.padding;
export const contentWidth = (width: number, padding: number) => width - 2 * (padding + tokens.surfaceInset) - 2;
