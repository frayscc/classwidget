import { classroomHeading, tokens } from "../../shared/design-tokens.ts";
import { textWidth } from "../../shared/measure.ts";
import type { defaults, platformRows } from "./model.ts";

type Half = ReturnType<typeof platformRows>[number];
type Chip = { name: string; kind: string; width: number };
type Line = { chips: Chip[]; width: number };
const { space, type } = tokens;

function pack(chips: Chip[], width: number, gap: number) {
  const lines: Line[] = [];
  for (const chip of chips) {
    let line = lines.at(-1);
    if (!line || line.width + gap + chip.width > width) {
      line = { chips: [], width: 0 };
      lines.push(line);
    }
    line.width += (line.chips.length ? gap : 0) + chip.width;
    line.chips.push(chip);
  }
  return lines;
}

export function fitPeriods(halves: Half[], width: number, height: number, settings: typeof defaults, cardHeight = height + 2 * (tokens.padding + tokens.surfaceInset + 1)) {
  const headingSize = classroomHeading(cardHeight);
  const summary = settings.registerMode === "summary";
  const canSplit = width >= 220;
  const auto = settings.periodLayout !== "rows" && settings.periodLayout !== "columns";
  const columns = canSplit && (auto ? width >= 394 && width >= height * 1.65 : settings.periodLayout === "columns");
  const spacious = height >= 188 && width >= 300;

  function candidate(sideBySide: boolean, roomy: boolean, ring: boolean) {
    const gap = roomy ? space.small : space.tight;
    const inset = roomy ? space.small : space.tight;
    // A 25 DIP line plus two 2 DIP insets preserves the fourth row under the larger title.
    const chipHeight = roomy ? 36 : Math.ceil(type.caption * tokens.lineHeight) + space.tight;
    const titleSize = roomy ? type.body : type.caption;
    const titleHeight = Math.ceil(titleSize * tokens.lineHeight);
    const divider = gap * 2 + 1;
    const bodyHeight = height - Math.ceil(headingSize * tokens.lineHeight) - gap;
    const periodWidth = sideBySide ? Math.floor((width - divider) / 2) : width;
    const available = sideBySide ? bodyHeight : bodyHeight - divider;
    const band = sideBySide ? available : Math.floor(available / 2);
    const inline = band < titleHeight + gap + chipHeight;
    const usable = periodWidth - (ring ? tokens.ringDiameter + gap : 0);
    const lineHeight = chipHeight + gap;
    const blockHeight = (count: number) => count ? lineHeight * count - gap : 0;
    const separator = roomy || (usable >= 224 && usable < 300) ? space.small : space.tight;
    const measures = halves.map(half => {
      const ratio = summary && !settings.showRatio && half.progress !== undefined ? "" : half.value;
      const narrow = textWidth(half.label + ratio, titleSize) + gap + 2 > usable;
      const value = narrow && ratio.includes("/") ? ratio.split("/")[0] + "人" : ratio;
      const short = (inline && usable < 130) || textWidth(half.label + value, titleSize) + gap + 2 > usable;
      const label = short ? half.label[0] : half.label;
      const heading = textWidth(label + value, titleSize) + (value ? gap : 0) + 2;
      const spread = inline && !!value && half.groups.length && usable - heading - gap < 64;
      const nameWidth = inline ? usable - (spread ? textWidth(label, titleSize) : heading) - gap : usable;
      const chips: Chip[] = [];
      // Tiny cards keep the period marker fixed and move the count with the names.
      if (spread) chips.push({ name: value, kind: "", width: textWidth(value, type.caption) + 2 * inset });
      for (const group of half.groups) {
        const kind = summary ? (group.label === "请假" ? "假" : "迟") : "";
        for (const name of group.names) {
          chips.push({ name, kind, width: textWidth(name + kind, type.caption) + 2 * inset + (kind ? separator : 0) });
        }
      }
      const lines = pack(chips, nameWidth, gap);
      const needed = inline ? chipHeight : titleHeight + lines.length * lineHeight;
      const detail = half.detail.replace("假", "请假 ").replace("迟", "迟到 ");
      const status = settings.showStatusText && (!inline || !chips.length)
        ? [detail, half.detail].find(t => textWidth(t, type.caption) + gap + heading <= usable) : "";
      return { half, label, value: spread ? "" : value, status, nameWidth, chips, lines, needed };
    });

    // A busy morning may borrow unused rows from a quiet afternoon and vice versa.
    const [am, pm] = measures.map(m => ring ? Math.max(tokens.ringDiameter, m.needed) : m.needed);
    const morningHeight = am > band ? Math.min(am, available - Math.min(band, pm))
      : pm > band ? Math.max(am, available - pm) : band;
    const rows = measures.map(({ chips, lines, ...row }, i) => {
      const h = sideBySide || inline ? band : i === 0 ? morningHeight : available - morningHeight;
      const slots = inline ? 1 : Math.max(1, Math.floor((h - titleHeight) / lineHeight));
      const tooWide = lines.some(line => line.width > row.nameWidth);
      const horizontal = tooWide || (settings.nameScroll === "horizontal" ||
        (settings.nameScroll !== "vertical" && slots === 1));
      if (horizontal && lines.length > slots) {
        // Find the shortest track that uses all available rows before scrolling.
        let lo = Math.max(...chips.map(c => c.width)), hi = Math.ceil(chips.reduce((n,c) => n + c.width + gap, 0));
        while (lo < hi) {
          const mid = Math.floor((lo + hi) / 2);
          if (pack(chips, mid, gap).length <= slots) hi = mid;
          else lo = mid + 1;
        }
        lines = pack(chips, hi, gap);
      }
      const trackWidth = Math.max(0, ...lines.map(line => line.width));
      const trackHeight = blockHeight(lines.length);
      const viewportHeight = blockHeight(Math.min(slots, lines.length));
      const distance = horizontal ? Math.max(0, trackWidth - row.nameWidth) : trackHeight - viewportHeight;
      return { ...row, h, lines, trackWidth, trackHeight, viewportHeight, horizontal, distance };
    });
    const fits = rows.every(row => row.distance === 0 && (!ring ||
      (row.h >= tokens.ringDiameter && (!settings.showStatusText || !row.half.detail || row.status))));
    // Keep both column headings on one baseline even when only one list scrolls.
    const top = sideBySide ? Math.max(0, Math.floor((band - Math.max(ring ? tokens.ringDiameter : 0,
      ...rows.map(r => titleHeight + (r.viewportHeight ? gap + r.viewportHeight : 0)))) / 2)) : 0;
    return { rows, fits, headingSize, separator, top, sideBySide, ring, gap, titleSize, chipHeight, bodyHeight, periodWidth, inline, usable };
  }

  for (const sideBySide of (auto && canSplit ? [columns, !columns] : [columns])) {
    if (spacious) {
      if (settings.showProgress && summary && (!sideBySide || width >= 492)) {
        const withRings = candidate(sideBySide, true, true);
        if (withRings.fits) return withRings;
      }
      const regular = candidate(sideBySide, true, false);
      if (regular.fits) return regular;
    }
    const compact = candidate(sideBySide, false, false);
    if (compact.fits) return compact;
  }
  return candidate(columns, false, false);
}
