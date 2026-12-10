import { createMemo, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { defaults, localDate, presentation, teachingProgress, weekday } from "./model";
import { tokens } from "../../shared/design-tokens";
import { font as sharedFont } from "../../shared/typography";
import { usePalette } from "../../shared/theme";

function Calendar() {
  const settings = useSettings(defaults);
  const p = usePalette(settings);
  const now = useClock("minute"); // SDK owns and cleans up the minute timer.
  // Memoize at day granularity: the minute check need not repaint a static date.
  const date = createMemo(() => localDate(now(), settings().dateFormat, settings().showYear));
  const day = createMemo(() => weekday(now()));
  const weeks = createMemo(() => teachingProgress(settings().currentWeek, settings().totalWeeks));
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const mode = () => presentation(size().width, size().height, settings().layout);
  const horizontal = () => mode().layout === "horizontal" || (mode().layout === "focus" && size().width / size().height >= 1.25);
  const shortVertical = () => mode().layout === "vertical" && size().width > size().height;
  const focus = () => mode().layout === "focus" && settings().showWeek;
  const k = () => Math.min(tokens.maxScale, size().scale);
  const ringVisible = () => settings().showProgress && !mode().compact;
  const padding = () => (mode().compact ? 16 : shortVertical() ? 14 : focus() ? 18 : 22) * k();
  const dateFont = () => {
    const requested = (focus() ? 12 : settings().showYear ? 17 : shortVertical() ? 22 : mode().compact ? 23 : 28) * k();
    const room = size().width - padding() * 2 - 2 - (horizontal() && ringVisible() ? 92 * k() : 0);
    const units = Array.from(date()).reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 0.65 : 1), 0);
    return Math.min(requested, room / (units + 0.1));
  };
  const font = (px: number, weight = 400): Style => sharedFont(px, k(), weight);
  const secondary = () => [settings().showWeek && !focus() ? `第${weeks().currentWeek}周` : "", settings().showWeekday ? day() : ""].filter(Boolean).join(" · ");
  const diameter = () => (horizontal() ? 76 : shortVertical() ? 40 : mode().layout === "focus" ? 62 : 72) * k();
  const weekFont = () => Math.min(32 * k(), (size().width - padding() * 2 - 2 - (horizontal() && ringVisible() ? 88 * k() : 0)) / 3.5);
  return (
    <view style={{ width: "100%", height: "100%", borderRadius: tokens.radius * k(), background: p().bg,
      border: `1px solid ${p().border}`, padding: padding(),
      fontFamily: tokens.fontFamily, color: p().text, flexDirection: horizontal() ? "row" : "column",
      alignItems: horizontal() ? "center" : "flex-start", justifyContent: "center", gap: (shortVertical() ? 8 : focus() ? 12 : 16) * k() }}>
      <view style={{ flexDirection: "column", flexGrow: horizontal() ? 1 : 0, flexShrink: 1, minWidth: 0, gap: (focus() ? 3 : 6) * k(), width: horizontal() ? undefined : "100%" }}>
        <Show when={focus()}>
          <text style={{ ...font(12), fontSize: dateFont(), color: p().secondary }}>{date()}</text>
          <text style={{ ...font(32, 600), fontSize: weekFont(), letterSpacing: -0.6 * k() }}>第{weeks().currentWeek}周</text>
        </Show>
        <Show when={!focus()}>
          <text style={{ ...font(28, 600), fontSize: dateFont(), letterSpacing: -0.5 * k() }}>{date()}</text>
        </Show>
        <Show when={secondary()}><text style={{ ...font(mode().compact ? 13 : 14, 500), color: p().secondary }}>{secondary()}</text></Show>
        <Show when={weeks().corrected}><text style={{ ...font(10), color: p().warning }}>周数已校正</text></Show>
      </view>
      <Show when={ringVisible()}>
        <view style={{ width: diameter(), height: diameter(), flexShrink: 0, alignSelf: horizontal() ? "center" : "flex-end", alignItems: "center", justifyContent: "center" }}>
          <svg width={diameter()} height={diameter()} viewBox="0 0 100 100" style={{ position: "absolute", left: 0, top: 0, width: diameter(), height: diameter() }}>
            <circle cx={50} cy={50} r={44} fill="none" stroke={p().track} strokeWidth={5} />
            <circle cx={50} cy={50} r={44} fill="none" stroke={p().accent} strokeWidth={5} strokeLinecap="round"
              strokeDasharray={[Math.PI * 88, Math.PI * 88]} strokeDashoffset={Math.PI * 88 * (1 - weeks().progress)}
              transform="rotate(-90 50 50)" style={{ transition: "stroke-dashoffset 420ms ease" }} />
          </svg>
          <Show when={!shortVertical()}><text style={{ ...font(12, 500), color: p().secondary, textAlign: "center" }}>{weeks().currentWeek} / {weeks().totalWeeks}</text></Show>
        </view>
      </Show>
    </view>
  );
}

mount(() => <Calendar />);
