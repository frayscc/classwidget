import { linesOf, textWidth } from "../../shared/measure.ts";
import { tokens } from "../../shared/design-tokens.ts";

export type AttendanceStatus = "absent" | "leave" | "late" | "early";

export type AttendanceEntry = {
  name: string;
  status: AttendanceStatus;
  note: string;
};

export type AttendanceRankEntry = {
  name: string;
  count: number;
};

export type AttendanceRankings = {
  daysCount: number;
  late: AttendanceRankEntry[];
  leave: AttendanceRankEntry[];
};

type HalfDay = {
  marked: boolean;
  presentCount: number;
  leaveCount: number;
  lateCount: number;
  entries: { name: string; status: "leave" | "late" }[];
};

export type AttendancePayload = {
  platform?: boolean;
  offline?: boolean;
  expired?: boolean;
  morning?: HalfDay;
  afternoon?: HalfDay;
  configured?: boolean;
  date?: string;
  expectedCount?: number;
  presentCount?: number;
  leaveCount?: number;
  lateCount?: number;
  absentCount?: number;
  earlyCount?: number;
  marked?: boolean;
  entries?: Array<{ name?: unknown; status?: unknown; note?: unknown }>;
  rankings?: {
    daysCount?: unknown;
    late?: Array<{ name?: unknown; count?: unknown }>;
    leave?: Array<{ name?: unknown; count?: unknown }>;
  };
  updatedAt?: string;
};

export type AttendanceSeverity = "unset" | "ok" | "warning" | "danger";

export type AttendanceView = {
  configured: boolean;
  expectedCount: number;
  presentCount: number;
  leaveCount: number;
  lateCount: number;
  absentCount: number;
  earlyCount: number;
  severity: AttendanceSeverity;
  statusText: string;
  summaryText: string;
  progress: number | undefined;
  entries: AttendanceEntry[];
  rankings: AttendanceRankings;
};

export const defaults = {
  registerMode: "summary",
  showRatio: true,
  periodLayout: "auto",
  nameScroll: "auto",
  showProgress: true,
  showStatusText: true,
  showNames: true,
  theme: "auto",
  material: "neutral",
  color: "green",
};

const VALID_STATUS = new Set<AttendanceStatus>(["absent", "leave", "late", "early"]);

export function entryStatusLabel(status: AttendanceStatus): string {
  switch (status) {
    case "absent": return "缺勤";
    case "leave": return "请假";
    case "late": return "迟到";
    case "early": return "早退";
  }
}

function asCount(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : 0;
}

function parseRankList(raw: unknown): AttendanceRankEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: AttendanceRankEntry[] = [];
  for (const item of raw) {
    const name = typeof item?.name === "string" ? item.name.trim() : "";
    const count = asCount(item?.count);
    if (name && count > 0) out.push({ name, count });
  }
  return out;
}

export function resolveAttendanceView(settings: Record<string, unknown>): AttendanceView {
  const t = (settings._teaching ?? null) as AttendancePayload | null;
  const rankings: AttendanceRankings = {
    daysCount: asCount(t?.rankings?.daysCount),
    late: parseRankList(t?.rankings?.late),
    leave: parseRankList(t?.rankings?.leave),
  };
  const expectedCount = asCount(t?.expectedCount);
  if (!t || t.configured !== true || expectedCount <= 0) {
    return {
      configured: false,
      expectedCount: 0,
      presentCount: 0,
      leaveCount: 0,
      lateCount: 0,
      absentCount: 0,
      earlyCount: 0,
      severity: "unset",
      statusText: "未设置考勤",
      summaryText: "请在教学管理中设置应到人数",
      progress: undefined,
      entries: [],
      rankings,
    };
  }
  const presentCount = Math.min(expectedCount, asCount(t.presentCount));
  const leaveCount = asCount(t.leaveCount);
  const lateCount = asCount(t.lateCount);
  const absentCount = asCount(t.absentCount);
  const earlyCount = asCount(t.earlyCount);

  const entries: AttendanceEntry[] = [];
  for (const raw of t.entries ?? []) {
    const name = typeof raw?.name === "string" ? raw.name.trim() : "";
    const status = typeof raw?.status === "string" && VALID_STATUS.has(raw.status as AttendanceStatus)
      ? (raw.status as AttendanceStatus)
      : "leave";
    const note = typeof raw?.note === "string" ? raw.note.trim() : "";
    if (name) entries.push({ name, status, note });
  }

  let severity: AttendanceSeverity = "ok";
  if (absentCount > 0) severity = "danger";
  else if (leaveCount > 0 || lateCount > 0 || earlyCount > 0) severity = "warning";

  let statusText = "全员到齐";
  if (absentCount > 0) statusText = `缺勤 ${absentCount} 人`;
  else if (leaveCount > 0) statusText = `请假 ${leaveCount} 人`;
  else if (lateCount > 0) statusText = `迟到 ${lateCount} 人`;
  else if (earlyCount > 0) statusText = `早退 ${earlyCount} 人`;

  const parts: string[] = [];
  if (leaveCount > 0) parts.push(`请假${leaveCount}`);
  if (lateCount > 0) parts.push(`迟到${lateCount}`);
  if (absentCount > 0) parts.push(`缺勤${absentCount}`);
  if (earlyCount > 0) parts.push(`早退${earlyCount}`);

  return {
    configured: true,
    expectedCount,
    presentCount,
    leaveCount,
    lateCount,
    absentCount,
    earlyCount,
    severity,
    statusText,
    summaryText: parts.length > 0 ? parts.join(" · ") : "出勤正常",
    progress: Math.max(0, Math.min(1, presentCount / expectedCount)),
    entries,
    rankings,
  };
}

function estimateTextWidth(text: string, fontSize: number): number {
  let width = 0;
  for (const ch of text) {
    width += ch.charCodeAt(0) > 127 ? fontSize : fontSize * 0.58;
  }
  return width;
}

export function layoutWideRankPills(
  items: string[],
  innerWidth: number,
  maxRows = 1,
  fontSize = 20,
  gap = 8,
): { visible: string[]; overflow: number } {
  if (items.length === 0) return { visible: [], overflow: 0 };
  const pillW = (label: string) => Math.min(innerWidth, Math.ceil(estimateTextWidth(label, fontSize)) + 20);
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
      if (!place(pillW(label))) return false;
    }
    if (reserveW > 0 && !place(reserveW)) return false;
    return true;
  };
  if (fits(items, 0)) return { visible: items, overflow: 0 };
  for (let k = items.length - 1; k >= 1; k--) {
    const overflow = items.length - k;
    if (fits(items.slice(0, k), pillW(`+${overflow}`))) {
      return { visible: items.slice(0, k), overflow };
    }
  }
  return { visible: items.slice(0, 1), overflow: Math.max(0, items.length - 1) };
}

export const attendanceGeometry = {
  gap: 8,
  rowHeight: 42,
  rowGap: 6,
  colGap: 10,
} as const;

export function attendanceListLayout(input: {
  height: number;
  padding: number;
  count: number;
  hasPills: boolean;
  width?: number;
  headerHeight?: number;
  minColWidth?: number;
  maxCols?: number;
}) {
  const g = attendanceGeometry;
  const line = (px: number) => px * tokens.lineHeight;
  const inner = input.height - tokens.surfaceInset * 2 - input.padding * 2 - 2;
  const header =
    input.headerHeight !== undefined
      ? input.headerHeight
      : Math.max(tokens.ringDiameter, line(26) + line(52) * 0.9) + g.gap;
  const pills = input.hasPills ? 34 + g.gap : 0;
  const budget = inner - header - pills;
  const rowsFit = (b: number) => Math.max(0, Math.floor((b + g.rowGap) / (g.rowHeight + g.rowGap)));
  const maxRows = rowsFit(budget);

  const innerW = input.width !== undefined ? input.width - tokens.surfaceInset * 2 - input.padding * 2 - 2 : 0;
  const minW = input.minColWidth ?? 210;
  const maxCols = input.maxCols ?? 3;
  const columns =
    input.width !== undefined && input.width >= 480
      ? Math.max(1, Math.min(maxCols, Math.floor((innerW + g.colGap) / (minW + g.colGap))))
      : 1;

  if (maxRows * columns >= input.count) {
    return { rows: Math.ceil(input.count / columns), columns, capacity: input.count, overflow: false };
  }
  const withHint = budget - g.gap - line(tokens.type.caption);
  const rows = rowsFit(withHint);
  const capacity = Math.min(input.count, rows * columns);
  return { rows, columns, capacity, overflow: capacity < input.count };
}


// Never infer full attendance from missing, stale or inconsistent half-day data.
export function platformRows(t: AttendancePayload, mode: string, showNames: boolean) {
  const expected = asCount(t.expectedCount);
  const focused = mode === "leave" || mode === "late";
  return (["morning", "afternoon"] as const).map(slot => {
    const half = t[slot];
    const label = slot === "morning" ? "上午" : "下午";
    const entries = Array.isArray(half?.entries) ? half.entries : [];
    const leave = entries.filter(e => e?.status === "leave").length;
    const late = entries.filter(e => e?.status === "late").length;
    const valid = t.configured === true && !t.expired && expected > 0 && half?.marked === true &&
      Array.isArray(half.entries) && entries.length <= expected && leave + late === entries.length &&
      half.leaveCount === leave && half.lateCount === late && half.presentCount === expected - leave;
    if (!valid) {
      const pending = t.expired || half?.marked ? "待同步" : "未登记";
      return { label, value: pending, names: "", detail: "", progress: undefined, warning: false, groups: [] };
    }
    const count = mode === "late" ? late : leave;
    const groups = (["leave", "late"] as const).map(status => ({
      label: entryStatusLabel(status),
      names: showNames && (!focused || status === mode)
        ? entries.filter(e => e.status === status && typeof e.name === "string")
          .reverse().map(e => e.name.trim()).filter(Boolean) : [],
    })).filter(group => group.names.length > 0);
    const names = showNames ? entries
      .filter(e => (!focused || e.status === mode) && typeof e.name === "string")
      .reverse().map(e => focused ? e.name : e.name + " " + entryStatusLabel(e.status)).join("、") : "";
    return {
      label, names, groups, value: focused ? count + "人" : half.presentCount + "/" + expected,
      detail: focused ? "" : entries.length ? "假" + leave + " 迟" + late : "全勤",
      progress: half.presentCount / expected,
      warning: focused ? count > 0 : entries.length > 0,
    };
  });
}

type HalfRow = ReturnType<typeof platformRows>[number];
type EntryLine = { slot: number; label: string; names: string };
type AttendancePage = {
  halves: (HalfRow & { detailLines: EntryLine[]; inline: string })[];
  extras: EntryLine[];
  gap: number;
  size: number;
  ring: boolean;
};

export function attendancePages(halves: HalfRow[], width: number, height: number, focused: boolean, showProgress: boolean) {
  // Use complete names as wrapping units. The two periods share unused lines.
  function layout(size: number, gap: number, ring: boolean) {
    const usable = width - (ring ? tokens.ringDiameter + tokens.space.small : 0);
    const rows = halves.map((half, slot) => {
      const detailLines: EntryLine[] = [];
      let inline = "";
      for (const group of half.groups) {
        const label = focused ? "" : group.label;
        const all = group.names.join("  ");
        const full = label ? label + " " + all : all;
        const heading = textWidth(half.label + half.value, size) + 18;
        if (half.groups.length === 1 && textWidth(full, 20) <= usable - heading) {
          inline = full;
          continue;
        }
        const indent = label ? 48 : 0;
        let names = "";
        for (const name of group.names) {
          const candidate = names ? names + "  " + name : name;
          if (names && textWidth(candidate, 20) > usable - indent) {
            detailLines.push({ slot, label, names });
            names = "";
          }
          if (textWidth(name, 20) > usable - indent) {
            for (const part of linesOf(name, usable, 20)) detailLines.push({slot, label: "", names: part});
          } else names = names ? names + "  " + name : name;
        }
        if (names) detailLines.push({ slot, label, names });
      }
      return { ...half, detailLines, inline };
    });
    const summaryHeight = Math.ceil(size * tokens.lineHeight);
    const detailHeight = Math.ceil(tokens.type.caption * tokens.lineHeight) + tokens.space.tight;
    const available = height - summaryHeight - 2 * gap;
    const needed = rows.reduce((sum, row) =>
      sum + Math.max(ring ? tokens.ringDiameter : 0, summaryHeight + row.detailLines.length * detailHeight), 0);
    return { rows, size, gap, ring, fits: needed <= available,
      lines: Math.max(0, Math.floor((available - 2 * summaryHeight) / detailHeight)) };
  }
  const roomy = height >= 194 && width >= 300;
  const candidates = [
    ...(roomy && showProgress && !focused && width >= 345 ? [layout(24, 10, true)] : []),
    ...(roomy ? [layout(24, 10, false)] : []),
    layout(20, 4, false),
  ];
  for (const { rows, fits, size, gap, ring } of candidates) {
    if (fits) return [{halves: rows, extras: [], size, gap, ring}];
  }
  const {rows, lines, gap, size} = candidates[candidates.length - 1];
  const all = rows.flatMap(row => row.detailLines);
  const result: AttendancePage[] = [];
  const base = { size, gap, ring: false, extras: [] };
  const empty = rows.map(row => ({...row, detailLines: []}));
  if (!lines) {
    result.push({ ...base, halves: empty });
    for (const line of all) {
      const half = rows[line.slot];
      const heading = half.label + (line.label || (focused ? "" : half.detail));
      for (const part of linesOf(line.names, width, 20)) {
        result.push({ ...base, halves: [], extras: [{ ...line, names: part, label: heading }] });
      }
    }
  } else {
    for (let start = 0; start < all.length; start += lines) {
      const batch = all.slice(start, start + lines);
      result.push({ ...base, halves: rows.map((row, slot) => ({
        ...row, detailLines: batch.filter(line => line.slot === slot),
      })) });
    }
  }
  return result;
}
