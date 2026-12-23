import { linesOf, textWidth } from "../../shared/measure.ts";
import { tokens } from "../../shared/design-tokens.ts";

export type AnnouncementPriority = "normal" | "important" | "urgent";

export type AnnouncementItem = {
  id: string;
  title: string;
  body: string;
  pinned: boolean;
  priority: AnnouncementPriority;
  startDate: string;
  endDate: string;
};

export type AnnouncementPayload = {
  date?: string;
  totalActive?: number;
  items?: Array<{
    id?: unknown;
    title?: unknown;
    body?: unknown;
    pinned?: unknown;
    priority?: unknown;
    startDate?: unknown;
    endDate?: unknown;
  }>;
};

export const defaults = {
  showPinnedBadge: true,
  showExpiry: true,
  pinnedOnly: false,
  theme: "auto",
  material: "neutral",
  color: "purple",
};

const PRIORITIES = new Set<AnnouncementPriority>(["normal", "important", "urgent"]);

export function resolveAnnouncements(settings: Record<string, unknown>, pinnedOnly: boolean): AnnouncementItem[] {
  const t = (settings._teaching ?? null) as AnnouncementPayload | null;
  if (!t || !Array.isArray(t.items)) return [];
  const items: AnnouncementItem[] = [];
  for (const raw of t.items) {
    const title = typeof raw?.title === "string" ? raw.title.trim() : "";
    const body = typeof raw?.body === "string" ? raw.body.trim() : "";
    if (!title && !body) continue;
    const pinned = Boolean(raw?.pinned);
    if (pinnedOnly && !pinned) continue;
    const priority = typeof raw?.priority === "string" && PRIORITIES.has(raw.priority as AnnouncementPriority)
      ? (raw.priority as AnnouncementPriority)
      : "normal";
    items.push({
      id: typeof raw?.id === "string" ? raw.id : String(items.length + 1),
      title: title || body,
      body,
      pinned,
      priority,
      startDate: typeof raw?.startDate === "string" ? raw.startDate.trim() : "",
      endDate: typeof raw?.endDate === "string" ? raw.endDate.trim() : "",
    });
  }
  const rank = { urgent: 2, important: 1, normal: 0 };
  return items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || rank[b.priority] - rank[a.priority]);
}

export function formatShortDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso.trim();
  return `${Number(m[2])}月${Number(m[3])}日`;
}

export type NoticeLine = {
  kind: "title" | "body" | "meta";
  text: string;
  size: number;
  before: number;
  highlight: boolean;
  first: boolean;
};

// Pack complete notices first. Only a notice taller than the entire available
// body can span pages. Break by measured line, never by a fixed character cap.
export function announcementPages(items: AnnouncementItem[], width: number, height: number, badges: boolean, expiry: boolean) {
  // Choose type from the usable space, independently of how many notices
  // arrive. Overflow tightens spacing or paginates, never shrinks the text.
  const standard = width >= 185 && height >= 114;
  const wide = width >= 350 && height >= 180;
  const titleSize = wide ? tokens.type.date : standard ? tokens.type.compactTitle
    : width >= 120 ? tokens.type.body : tokens.type.label;
  const bodySize = wide ? tokens.type.status : standard ? tokens.type.body : tokens.type.label;
  const layout = (spacious: boolean, dates: boolean) => {
    const pages: NoticeLine[][] = [[]];
    let used = 0;
    const newPage = () => { pages.push([]); used = 0; };
    for (const item of items) {
      const prefix = badges && item.pinned ? "置顶" : item.priority === "urgent" ? "紧急" : item.priority === "important" ? "重要" : "";
      const lines: NoticeLine[] = [];
      function append(text: string, kind: NoticeLine["kind"], size: number, before: number) {
        for (const paragraph of text.split(/\r\n?|\n/)) {
          const parts = linesOf(paragraph, width, size);
          // Avoid a final Han character or full stop occupying a row on its own.
          // Balance only within this paragraph, preserving explicit newlines.
          const last = parts.length - 1;
          if (last > 0 && /^[\u3400-\u9fff。！？，；：]$/.test(parts[last])) {
            const tail = parts[last - 1].match(/.[\u3400-\u9fff]([\u3400-\u9fff]{1,2})$/u)?.[1];
            if (tail && textWidth(tail + parts[last], size) <= width) {
              parts[last - 1] = parts[last - 1].slice(0, -tail.length);
              parts[last] = tail + parts[last];
            }
          }
          for (const part of parts) {
            lines.push({ first: !lines.length, kind, size, before, text: part, highlight: !!prefix });
            before = 0;
          }
        }
      }
      const first = spacious ? tokens.space.section : tokens.space.small;
      const separator = width < 120 ? " " : textWidth(prefix + " · " + item.title, titleSize) <= width ? " · " : "·";
      const title = (prefix ? prefix + separator : "") + item.title;
      const body = item.body === item.title ? "" : item.body;
      const date = dates && item.endDate ? "至 " + formatShortDate(item.endDate) : "";
      if (!spacious && body && !body.includes("\n") && textWidth(title + "  " + body, titleSize) <= width) {
        append(title + "  " + body, "title", titleSize, first);
      } else {
        append(title, "title", titleSize, first);
        if (body) append(body, "body", bodySize, spacious ? tokens.space.tight : 0);
      }
      if (date) append(date, "meta", tokens.type.caption, spacious ? tokens.space.tight : 0);
      const lineHeight = (line: NoticeLine) => Math.ceil(line.size * tokens.lineHeight);
      const full = lines.reduce((sum, line) => sum + line.before + lineHeight(line), 0) - first;
      if (used && used + first + full > height) newPage();
      for (const line of lines) {
        if (used && used + line.before + lineHeight(line) > height) newPage();
        if (!used) line.before = 0;
        used += line.before + lineHeight(line);
        pages[pages.length - 1].push(line);
      }
    }
    return pages;
  };
  if (standard) {
    const roomy = layout(true, expiry);
    if (roomy.length === 1) return roomy;
  }
  const compact = layout(false, expiry);
  if (!expiry || compact.length <= 1) return compact;
  const contentOnly = layout(false, false);
  return contentOnly.length < compact.length ? contentOnly : compact;
}

// Each native track holds at most two viewports. Adjacent tracks share the
// visible lines at their boundary, even when the cut falls inside a line.
export function noticeTracks(pages: NoticeLine[][], height: number) {
  if (height <= 0 || pages.length < 2) return [];
  let total = 0;
  const lines = pages.flat().map(line => {
    const top = total;
    const before = top && line.first ? tokens.space.small : line.before;
    total += before + Math.ceil(line.size * tokens.lineHeight);
    return { ...line, before, top, bottom: total };
  });
  const tracks = [];
  let first = 0, last = 0;
  for (let y = 0; y < total - height; y += height) {
    const distance = Math.min(height, total - height - y);
    while (lines[first].bottom <= y) first++;
    while (last < lines.length && lines[last].top < y + distance + height) last++;
    tracks.push({ lines: lines.slice(first, last), offset: y - lines[first].top,
      height: lines[last - 1].bottom - lines[first].top, distance });
  }
  return tracks;
}
