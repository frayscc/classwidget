import { createMemo, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings } from "@vitrine/sdk";
import { ProgressRing } from "../../shared/progress-ring";
import { countdownProgress } from "./progress";
import { surface } from "../../shared/surfaces";
import { cardPadding } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { countdown, defaults, eventTitle } from "./model";

function Countdown() {
 const settings = useSettings({ ...defaults, startDate: "", showProgress: true }), p = usePalette(settings, "indigo"), now = useClock("minute");
 const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
 const state = createMemo(() => countdown(now(), settings().targetDate, settings().targetTime), undefined, { equals: (a,b) => JSON.stringify(a) === JSON.stringify(b) });
 const title = createMemo(() => eventTitle(settings().eventName));
 const compact = () => size().width < 210;
 const large = () => size().height >= 260 && size().width >= 260;
 const detailRoom = (extra = 0) => {
  const available = size().height - 2 * (cardPadding(compact()) + tokens.surfaceInset + 1);
  const target = settings().showTargetDate ? (state().targetLabel.includes(" ") ? 63 : 33) : 0;
  const summary = Math.max(ringVisible() ? tokens.ringDiameter : 0, (large() ? 32 : 27) + (showValue() ? 6 + Math.ceil(valueSize() * tokens.displayLineHeight) : 0));
  return !compact() && summary + target + extra <= available;
 };
 const ringVisible = () => settings().showProgress && !compact() && settings().showDays && (state().kind === "future" || state().kind === "today" || state().kind === "ended");
 const ring = createMemo(() => countdownProgress(now(), settings().startDate, settings().targetDate, settings().targetTime));
 const numeric = () => state().kind === "future";
 const showValue = () => settings().showDays || !numeric();
 const showDate = () => settings().showTargetDate && (detailRoom() || (!showValue() && !compact())) && !!state().targetLabel;
 const label = (px: number = tokens.type.label) => ({ ...font(px, 1, 600), color: p().text, width: "100%", textOverflow: "ellipsis" as const });
 const stackUnit = () => compact() && state().value.length > 4;
 const valueSize = () => {
  const desired = numeric() ? compact() ? 40 : large() ? 80 : 52 : compact() ? 20 : 36;
  const room = size().width - 2 * cardPadding(compact()) - 10 - (ringVisible() ? tokens.ringDiameter + tokens.ringGap : 0) - (numeric() && !stackUnit() ? compact() ? 22 : 30 : 0);
  return Math.max(20, Math.min(desired, room / Math.max(1, state().value.length * (numeric() ? .65 : 1))));
 };
 return <view style={{ ...surface(p(), size().width, size().height), padding: cardPadding(compact()), flexDirection: "column", justifyContent: "center", gap: 6 }}>
 <view style={{ width: "100%", flexDirection: "row", alignItems: "center", gap: 12 }}>
 <view style={{ flexDirection: "column", width: ringVisible() ? size().width - 48 - tokens.ringDiameter - tokens.ringGap : "100%", minWidth: 0, gap: 6 }}>
  <text style={label(compact() ? 20 : large() ? 26 : 22)}>{title()}</text>
  <Show when={showValue()}>
   <view style={{ flexDirection: "row", alignItems: "baseline", gap: 2, width: "100%", minWidth: 0 }}>
    <text style={{ ...font(valueSize(), 1, 600), lineHeight: tokens.displayLineHeight, color: p().accent, flexShrink: 1, minWidth: 0, textOverflow: "clip" }}>{state().value}</text>
    <Show when={numeric() && settings().showDays && !stackUnit()}><text style={{ ...font(compact() ? 20 : 28, 1, 600), color: p().accent, flexShrink: 0 }}>天</text></Show>
   </view>
  </Show>
  <Show when={stackUnit() && numeric() && settings().showDays}><text style={label(tokens.type.caption)}>天</text></Show>
  </view>
  <Show when={ringVisible()}><ProgressRing diameter={tokens.ringDiameter} progress={ring().progress} label="" accent={p().accent} track={p().track} text={p().text} /></Show>
 </view>
  <Show when={showDate()}><view style={{ flexDirection: "column", gap: 4 }}><text style={label(large() ? 24 : 22)}>{state().targetLabel.split(" ")[0]}</text><Show when={state().targetLabel.includes(" ")}><text style={label(tokens.type.caption)}>{state().targetLabel.split(" ")[1]}</text></Show></view></Show>
  <Show when={detailRoom(31) && settings().showDays && state().detail}><text style={label(tokens.type.caption)}>{state().detail}</text></Show>
  <Show when={ringVisible() && ring().error && size().height >= 200}><text style={{ ...label(tokens.type.caption), color: p().warning }}>{ring().error}</text></Show>
  <Show when={state().error && size().height >= 200}><text style={{ ...label(tokens.type.caption), color: p().warning }}>{state().error}</text></Show>
 </view>;
}
mount(() => <Countdown />);
