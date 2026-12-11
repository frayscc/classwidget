import { tokens } from "../../shared/design-tokens.ts";

// Both the native view and its capacity calculation consume these dimensions.
export const listGeometry = { gap: 6, marginTop: 8, rowGap: 4, rowHeight: 64, border: 1, progressHeight: 4 } as const;

export function scheduleListLayout(input: { height: number; padding: number; count: number; current: boolean; next: boolean; source: boolean }) {
 const g = listGeometry;
 const line = (size: number) => size * tokens.lineHeight;
 const inner = input.height - tokens.surfaceInset * 2 - input.padding * 2 - g.border * 2;
 const header = line(tokens.type.scheduleHeading)
  + (input.current || input.next ? g.gap + line(tokens.type.status) : 0)
  + (input.current ? g.gap + g.progressHeight : 0);
 const footer = input.source ? g.gap + line(tokens.type.caption) : 0;
 const budget = inner - header - footer;
 const listHeight = (count: number) => count > 0 ? g.gap + g.marginTop + count * g.rowHeight + (count - 1) * g.rowGap : 0;
 // The resize hint must not itself evict the last row when the full list fits.
 if (listHeight(input.count) <= budget + 0.001) return { rows: input.count, overflow: false };
 const withHint = budget - g.gap - line(tokens.type.caption);
 const rows = Math.max(0, Math.min(input.count, Math.floor((withHint - g.gap - g.marginTop + g.rowGap) / (g.rowHeight + g.rowGap))));
 return { rows, overflow: true };
}
