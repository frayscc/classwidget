import { textWidth } from "../../shared/measure.ts";
import { tokens } from "../../shared/design-tokens.ts";

export type DutySlot = {
  area: string;
  members: string[];
  memberIds?: string[];
};

export type DutySkipRankEntry = {
  name: string;
  count: number;
};

export type DutyPayload = {
  configured?: boolean;
  date?: string;
  week?: number;
  parity?: "odd" | "even";
  isRestDay?: boolean;
  today?: {
    groupName?: string;
    leader?: { actual?: string };
    flexible?: boolean;
    isOverride?: boolean;
    note?: string;
    people?: DutyPerson[];
    slots?: Array<{ area?: unknown; members?: unknown; memberIds?: string[] }>;
  } | null;
  next?: { label?: unknown; groupName?: unknown } | null;
  skipRanking?: Array<{ name?: unknown; count?: unknown }>;
};

export type DutyView = {
  configured: boolean;
  isRestDay: boolean;
  groupName: string;
  leader: string;
  flexible: boolean;
  isOverride: boolean;
  note: string;
  slots: DutySlot[];
  members: string[];
  people: DutyPerson[];
  nextText: string;
  skipRanking: DutySkipRankEntry[];
};

export const defaults = {
  displayMode: "today",
  showGroup: true,
  showRoles: true,
  showNext: true,
  showLeaderCounts: true,
  theme: "auto",
  material: "neutral",
  color: "orange",
};

function normalizeMembers(raw: unknown): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(/[、,，\s]+/)
      : [];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      const s = item.trim();
      if (s) out.push(s);
    }
  }
  return out;
}

function parseSkipRanking(raw: unknown): DutySkipRankEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: DutySkipRankEntry[] = [];
  for (const item of raw) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const count = typeof item?.count === "number" && Number.isFinite(item.count) ? Math.round(item.count) : 0;
    if (name && count > 0) out.push({ name, count });
  }
  return out;
}

export function resolveDutyView(settings: Record<string, unknown>): DutyView {
  const t = (settings._teaching ?? null) as DutyPayload | null;
  const skipRanking = parseSkipRanking(t?.skipRanking);
  if (!t || t.configured !== true) {
    return {
      configured: false,
      isRestDay: false,
      groupName: "",
      leader: "",
      flexible: false,
      isOverride: false,
      note: "",
      slots: [],
      members: [],
      people: [],
      nextText: "",
      skipRanking,
    };
  }
  const slots: DutySlot[] = [];
  const seen = new Set<string>();
  const members: string[] = [];
  for (const rawSlot of t.today?.slots ?? []) {
    const area = typeof rawSlot?.area === "string" ? rawSlot.area.trim() : "";
    const slotMembers = normalizeMembers(rawSlot?.members);
    if (!area && slotMembers.length === 0) continue;
    slots.push({ area: area || "值日", members: slotMembers, memberIds: rawSlot.memberIds });
    for (const m of slotMembers) {
      if (!seen.has(m)) {
        seen.add(m);
        members.push(m);
      }
    }
  }
  const nextLabel = typeof t.next?.label === "string" ? t.next.label.trim() : "";
  const nextGroup = typeof t.next?.groupName === "string" ? t.next.groupName.trim() : "";
  const nextText = [nextLabel, nextGroup].filter(Boolean).join(" · ");
  return {
    configured: true,
    isRestDay: Boolean(t.isRestDay),
    leader: typeof t.today?.leader?.actual === "string" ? t.today.leader.actual.trim() : "",
    flexible: t.today?.flexible === true,
    groupName: typeof t.today?.groupName === "string" ? t.today.groupName.trim() : "",
    isOverride: Boolean(t.today?.isOverride),
    note: typeof t.today?.note === "string" ? t.today.note.trim() : "",
    slots,
    members,
    people: Array.isArray(t.today?.people) ? t.today.people
      .filter(m => m && typeof m.id === "string" && m.id && typeof m.name === "string" && m.name.trim())
      .map(m => ({ id: m.id, name: m.name.trim(), isLeader: m.isLeader === true,
        count: typeof m.count === "number" && Number.isSafeInteger(m.count) && m.count >= 0 ? m.count : undefined })) : [],
    nextText,
    skipRanking,
  };
}

export function compactDutyValue(members: string[]): string {
  if (members.length === 0) return "待安排";
  if (members.length === 1) return members[0];
  return `${members[0]} 等${members.length}人`;
}

export function wideMembersSummary(members: string[], maxInline = 6): { text: string; overflow: number } {
  if (members.length === 0) return { text: "今日暂无值日人员", overflow: 0 };
  if (members.length <= maxInline) return { text: members.join("、"), overflow: 0 };
  const shown = members.slice(0, maxInline - 1);
  return { text: shown.join("、"), overflow: members.length - shown.length };
}

function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 127 ? fontSize : fontSize * 0.58;
  }
  return width;
}

export function layoutWideChips(
  items: string[],
  innerWidth: number,
  maxRows = 1,
  fontSize = 20,
  gap = 8,
): { visible: string[]; overflow: number } {
  if (items.length === 0) return { visible: [], overflow: 0 };
  const chipW = (label: string) => Math.min(innerWidth, Math.ceil(estimateTextWidth(label, fontSize)) + 20);
  const fits = (slice: string[], reserveW: number) => {
    let row = 0;
    let used = 0;
    const place = (w: number) => {
      if (used === 0) {
        used = w;
      } else if (used + gap + w <= innerWidth) {
        used += gap + w;
      } else {
        row += 1;
        used = w;
      }
      return row < maxRows;
    };
    for (const label of slice) {
      if (!place(chipW(label))) return false;
    }
    if (reserveW > 0 && !place(reserveW)) return false;
    return true;
  };
  if (fits(items, 0)) return { visible: items, overflow: 0 };
  for (let k = items.length - 1; k >= 1; k--) {
    const overflow = items.length - k;
    if (fits(items.slice(0, k), chipW(`+${overflow}`))) {
      return { visible: items.slice(0, k), overflow };
    }
  }
  return { visible: items.slice(0, 1), overflow: Math.max(0, items.length - 1) };
}

export const dutyGeometry = {
  gap: 8,
  rowHeight: 50,
  rowGap: 6,
  colGap: 10,
  chipGap: 8,
  minChipW: 148,
  minSlotW: 180,
  minRankW: 200,
} as const;

export function dutyListLayout(input: {
  width: number;
  height: number;
  padding: number;
  count: number;
  hasNext: boolean;
  mode?: "chips" | "slots" | "rank";
}) {
  const g = dutyGeometry;
  const line = (px: number) => px * tokens.lineHeight;
  const innerH = input.height - tokens.surfaceInset * 2 - input.padding * 2 - 2;
  const innerW = input.width - tokens.surfaceInset * 2 - input.padding * 2 - 2;
  const header = line(26) + g.gap;
  const nextFooter = input.hasNext ? g.gap + line(tokens.type.caption) : 0;
  const budget = innerH - header - nextFooter;

  const rowsFit = (b: number) => Math.max(0, Math.floor((b + g.rowGap) / (g.rowHeight + g.rowGap)));
  const maxRows = rowsFit(budget);

  const mode = input.mode ?? "chips";
  const minW = mode === "slots" ? g.minSlotW : mode === "rank" ? g.minRankW : g.minChipW;
  const colGap = mode === "chips" ? g.chipGap : g.colGap;
  const maxCols = mode === "slots" ? 3 : 4;
  const possibleCols = Math.max(1, Math.min(maxCols, Math.floor((innerW + colGap) / (minW + colGap))));

  const columns =
    input.height >= 200 && input.count > maxRows && maxRows > 0
      ? Math.min(possibleCols, Math.max(1, Math.ceil(input.count / maxRows)))
      : input.height >= 200 && maxRows === 0
        ? possibleCols
        : 1;

  if (maxRows * columns >= input.count) {
    return { columns, capacity: input.count, overflow: false };
  }
  const withOverflowHint = innerH - header - g.gap - line(tokens.type.caption);
  const rowsWithHint = rowsFit(withOverflowHint);
  const hintCols =
    input.height >= 200 && input.count > rowsWithHint && rowsWithHint > 0
      ? Math.min(possibleCols, Math.max(1, Math.ceil(input.count / rowsWithHint)))
      : columns;
  const capacity = Math.min(input.count, rowsWithHint * hintCols);
  return { columns: hintCols, capacity, overflow: capacity < input.count };
}

export type DutyPerson = { id: string; name: string; count?: number; isLeader: boolean };
export type Member = DutyPerson & { area?: string };
export function dutyPeople(view: DutyView, roles: boolean): Member[] {
  const people: DutyPerson[] = view.people.length ? view.people : (
    view.leader ? [view.leader, ...view.members.filter(m => m !== view.leader)] : view.members
  ).map(name => ({ id: "", name, isLeader: name === view.leader }));
  const ordered = [...people].sort((a, b) => Number(b.isLeader) - Number(a.isLeader));
  if (!roles || !view.slots.length) return ordered;
  const assigned = new Set<DutyPerson>();
  const members: Member[] = [];
  for (const slot of view.slots) {
    if (!slot.members.length) members.push({ area: slot.area, name: "待定", id: "", isLeader: false });
    slot.members.forEach((name, i) => {
      const matches = people.filter(p => p.name === name);
      const person = slot.memberIds?.[i] ? matches.find(p => p.id === slot.memberIds![i]) :
        matches.length === 1 ? matches[0] : undefined;
      if (person) assigned.add(person);
      else if (matches.length > 1) return;
      members.push({ ...(person ?? { name, id: "", isLeader: false }), area: slot.area });
    });
  }
  return [...members, ...ordered.filter(p => !assigned.has(p))];
}

type Chip = Member & { width: number; badge: string; badgeWidth: number; heading: string };
export function memberGrid(view: DutyView, roles: boolean, badges: boolean, width: number, height: number) {
  const list = dutyPeople(view, roles);
  const small = height < 96;
  // All dimensions used for packing also drive the native rows. Try roomy
  // chips, tighter spacing, then extra lines before reserving a +N badge.
  const layouts = [
    { inset: 10, gap: 8, rowHeight: 40, size: small ? 20 : 22 },
    { inset: 8, gap: 6, rowHeight: 36, size: 20 },
    { inset: 4, gap: 4, rowHeight: 30, size: 20 },
    { inset: 2, gap: 2, rowHeight: 30, size: 20 },
  ];
  function pack(people: Member[], layout: typeof layouts[number]) {
    const {inset, gap, rowHeight, size} = layout;
    const maxRows = Math.max(1, Math.floor((height + gap) / (rowHeight + gap)));
    const rows: Chip[][] = [[]];
    let used = 0;
    let last = "";
    let count = 0;
    for (const person of people) {
      const badge = badges && person.count !== undefined ? String(person.count) : "";
      const badgeWidth = badge ? textWidth(badge, tokens.type.dutyBadge) + (inset === 2 && width < 300 ? 3 : inset === 2 ? 6 : 10) : 0;
      const chip = () => {
        const heading = person.area && last !== person.area ? person.area : "";
        const natural = 2 * inset + textWidth(person.name, size)
          + (badge ? badgeWidth + Math.min(gap, 4) : 0)
          + (heading ? textWidth(heading, 20) + gap : 0);
        return { ...person, heading, badge, badgeWidth, width: Math.min(width, natural) };
      };
      let item = chip();
      if (used && used + gap + item.width > width) {
        if (rows.length === maxRows) break;
        rows.push([]);
        used = 0;
        last = "";
        item = chip();
      }
      rows[rows.length-1].push(item);
      used += (used ? gap : 0) + item.width;
      last = person.area ?? "";
      count++;
    }
    return { rows, count, ...layout };
  }
  let complete;
  for (const layout of layouts) {
    const result = pack(list, layout);
    if (result.count === list.length && (!complete || (small && result.rows.length < complete.rows.length))) complete = result;
  }
  if (complete) return { ...complete, overflow: 0 };
  const flat = roles ? dutyPeople(view, false) : list;
  const tight = layouts[layouts.length - 1];
  const most = pack(flat, tight);
  if (most.count === flat.length) return { ...most, overflow: 0 };
  if (width < 120) return { ...most, overflow: flat.length - most.count };
  for (let n = most.count; n > 0; n--) {
    const overflow = flat.length - n;
    const result = pack([...flat.slice(0, n), { name: "+" + overflow, id: "", isLeader: false }], tight);
    if (result.count === n + 1) return { ...result, overflow };
  }
  return { ...most, overflow: flat.length - most.count };
}
