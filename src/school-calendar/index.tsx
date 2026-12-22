import { createMemo, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { defaults, localDate, resolveTermWeeks, weekday } from "./model";
import { ProgressRing } from "../../shared/progress-ring";
import { surface } from "../../shared/surfaces";
import { cardPadding } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font as sharedFont } from "../../shared/typography";
import { usePalette } from "../../shared/theme";

function Calendar() {
  const settings = useSettings(defaults), p = usePalette(settings, "red"), now = useClock("minute");
  const date = createMemo(() => localDate(now(), settings().dateFormat, settings().showYear));
  const day = createMemo(() => weekday(now()));
  const weeks = createMemo(() => resolveTermWeeks(settings()));
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const compact = () => size().width < 210;
  const large = () => size().width >= 260 && size().height >= 260;
  const focus = () => settings().layout === "focus" && settings().showWeek;
  const horizontal = () => !compact() && (size().height < 200 || (size().width > size().height * 1.3 && settings().layout !== "vertical"));
  const ringVisible = () => settings().showProgress && !compact();
  const text = (px: number, accent = false): Style => ({ ...sharedFont(px, 1, 600), color: accent ? p().accent : p().text, width: "100%", textOverflow: "ellipsis" });
  const secondary = () => [settings().showWeek && !focus() ? `第${weeks().currentWeek}周` : "", settings().showWeekday ? day() : ""].filter(Boolean).join(" · ");
  const roomForWeekday = () => {
    const labels = 2 + Number(settings().showWeek) + Number(settings().showYear) + Number(weeks().corrected);
    const required = labels * 25 + 8 * (labels - 1) + (focus() ? 5 : 0);
    return size().height - 2 * (cardPadding(true) + tokens.surfaceInset + 1) >= required;
  };
  const splitYear = () => settings().showYear;
  const dateLine = () => splitYear() ? localDate(now(), settings().dateFormat, false) : date();
  const diameter = () => horizontal() ? tokens.ringDiameter : Math.min(104, size().height - (settings().showYear ? 200 : focus() ? 180 : 142));
  return <view style={{ ...surface(p(), size().width, size().height), padding: cardPadding(compact()), flexDirection: horizontal() ? "row" : "column", justifyContent: large() ? "space-between" : "center", alignItems: "flex-start", gap: 8 }}>
    <view style={{ flexDirection: "column", minWidth: 0, flexShrink: 1, width: horizontal() ? size().width - 48 - (ringVisible() ? diameter() + 8 : 0) : "100%", gap: horizontal() && settings().showYear ? 4 : 8 }}>
      <Show when={splitYear()}><text style={text(tokens.type.caption)}>{now().getFullYear()}年</text></Show>
      <text style={text(settings().showYear && horizontal() ? 22 : focus() ? 20 : compact() ? 20 : large() ? 40 : ringVisible() ? 32 : 36, !focus())}>{dateLine()}</text>
      <Show when={focus()}><text style={text(compact() ? 24 : large() ? 40 : 30, true)}>第{weeks().currentWeek}周</text></Show>
      <Show when={!compact() && secondary() && !(focus() && settings().showYear)}><text style={text(horizontal() && ringVisible() ? 20 : large() ? 26 : 22)}>{secondary()}</text></Show>
      <Show when={compact() && settings().showWeek && !focus() && !(settings().showYear && weeks().corrected)}><text style={text(tokens.type.caption)}>第{weeks().currentWeek}周</text></Show>
      <Show when={compact() && settings().showWeekday && roomForWeekday()}><text style={text(tokens.type.caption)}>{day()}</text></Show>
      <Show when={weeks().corrected}><text style={{ ...text(tokens.type.caption), color: p().warning }}>{compact() ? "周数校正" : "周数已校正"}</text></Show>
    </view>
    <Show when={ringVisible()}>
      <view style={{ alignSelf: horizontal() ? "center" : "flex-end" }}><ProgressRing diameter={diameter()} progress={weeks().progress} label={`${weeks().currentWeek}/${weeks().totalWeeks}`} accent={p().accent} track={p().track} text={p().text} /></view>
    </Show>
  </view>;
}
mount(() => <Calendar />);
