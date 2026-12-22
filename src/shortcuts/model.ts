import { tokens } from "../../shared/design-tokens.ts";

export type Shortcut = { id: string; kind: "app" | "folder" | "web" | "computer" | "recycle"; label: string; icon?: string; glyph?: string };

// Only visual data crosses this boundary. A malformed item cannot redirect
// another tile or supply a shell command, executable, URL or icon path.
export function tiles(payload: unknown): Shortcut[] {
  if (!Array.isArray(payload)) return [];
  const result: Shortcut[] = [];
  const seen = new Set<string>();
  for (const item of payload.slice(0, 12)) {
    if (typeof item?.id !== "string" || !/^(?:[0-9]|1[01])$/.test(item.id) || seen.has(item.id)
      || !["app", "folder", "web", "computer", "recycle"].includes(item.kind) || typeof item.label !== "string") continue;
    const label = item.label.replace(/[\r\n\t]/g, " ").trim().slice(0, 80);
    if (!label) continue;
    const tile: Shortcut = { id: item.id, kind: item.kind, label };
    if ((item.kind === "folder" || item.kind === "web") && typeof item.glyph === "string"
      && /^[\p{Alphabetic}\p{Number}]{1,4}$/u.test(item.glyph)) {
      tile.glyph = item.glyph;
    }
    if (item.kind === "app" && typeof item.icon === "string" && item.icon.length <= 65536
      && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(item.icon)) {
      tile.icon = item.icon;
    }
    result.push(tile);
    seen.add(item.id);
  }
  return result;
}

// Folder and browser marks sit within the front panel.
// DirectWrite lays the whole line out first, then the host compresses only X.
export function monogram(text: string, side: number) {
  const chars = Array.from(text);
  const split = chars.length === 4;
  const size = Math.max(tokens.type.caption, Math.floor(side * .45 / (split ? 2 : 1)));
  const face = Math.min(side - tokens.space.small, Math.max(side * .62, size * (split ? 2 : 1) + tokens.space.tight));
  const bottom = Math.min(side, Math.max(side * .91, face + tokens.space.group));
  return {
    lines: split ? [chars.slice(0, 2).join(""), chars.slice(2).join("")] : [text],
    size, top: bottom - face, face,
    scaleX: split ? 1 : 1 / Math.max(1, chars.length),
  };
}

export function grid(width: number, height: number, count: number, names = true, glyphs = false) {
  const gap = tokens.space.tight;
  const label = names ? Math.ceil(tokens.type.caption * tokens.lineHeight) + gap : 0;
  const minSide = glyphs ? tokens.type.emphasis + tokens.space.small : 32;
  const footer = tokens.space.group + tokens.space.section;
  const minWidth = names ? tokens.type.caption * 3 + 2 * gap : Math.ceil(minSide / .75);
  const maxColumns = Math.max(1, Math.floor((width + gap) / (minWidth + gap)));
  const maxRows = (room: number) => Math.max(1, Math.floor((room + gap) / (label + minSide + gap)));
  // Check the capacity without navigation first. Never lose the last icon
  // because of controls which would not otherwise be needed.
  const paged = count > maxColumns * maxRows(height);
  const room = height - (paged ? footer + gap : 0);
  const capacity = Math.max(1, Math.min(count, maxColumns * maxRows(room)));
  let columns = 1, rows = 1, best = Infinity;
  for (let c = 1; c <= Math.min(capacity, maxColumns); c++) {
    const r = Math.ceil(capacity / c);
    if (r > maxRows(room)) continue;
    const score = Math.abs(Math.log((width / c) / (room / r))) + (r * c - capacity) / capacity;
    if (score < best) {
      columns = c;
      rows = r;
      best = score;
    }
  }
  const w = Math.floor((width - (columns - 1) * gap) / columns);
  const h = Math.floor((room - (rows - 1) * gap) / rows);
  const icon = Math.min(tokens.ringDiameter, h - label, Math.floor(w * .75));
  return { columns, rows, w, h, gap, icon, footer, capacity, pages: Math.ceil(count / capacity) };
}
