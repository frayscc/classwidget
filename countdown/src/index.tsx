import { createMemo, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings } from "@vitrine/sdk";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { countdown, defaults, eventTitle, layoutFor } from "./model";

function Countdown() {
  const settings = useSettings(defaults);
  const p = usePalette(settings);
  const now = useClock("minute");
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  // Equal display state means no render operations on ordinary minute ticks in date-only mode.
  const state = createMemo(() => countdown(now(), settings().targetDate, settings().targetTime), undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const title = createMemo(() => eventTitle(settings().eventName));
  const layout = () => layoutFor(size().width, size().height);
  const small = () => layout() === "small";
  const medium = () => layout() === "medium";
  const large = () => layout() === "large";
  const k = () => Math.min(tokens.maxScale, size().scale);
  const padding = () => (small() ? tokens.paddingSmall : tokens.padding) * k();
  const room = () => size().width - padding() * 2 - 2;
  const numeric = () => state().kind === "future";
  const showValue = () => settings().showDays || !numeric();
  const showDate = () => settings().showTargetDate && !small() && !!state().targetLabel;
  const dateOnly = () => state().targetLabel.split(" ")[0];
  const targetTime = () => state().targetLabel.split(" ")[1] ?? "";
  const unit = () => numeric() && settings().showDays;
  const valueFont = () => {
    const ideal = (numeric() ? large() ? tokens.type.countdownLarge : tokens.type.countdown : small() ? 22 : 28) * k();
    const available = medium() && showDate() ? room() * .53 : room();
    const units = numeric() ? state().value.length * .65 : state().value.length;
    return Math.max(1, Math.min(ideal, (available - (unit() ? 21 * k() : 0)) / (units + .1)));
  };
  const detail = () => settings().showDays && !small() ? state().detail : "";
  return (
    <view style={{ width: "100%", height: "100%", background: p().bg, color: p().text,
      border: `1px solid ${p().border}`, borderRadius: tokens.radius * k(), padding: padding(),
      fontFamily: tokens.fontFamily, flexDirection: "column", justifyContent: large() ? "space-between" : "center",
      gap: (small() ? tokens.space.text : tokens.space.small) * k() }}>
      <text style={{ ...font(small() ? tokens.type.compactLabel : tokens.type.label, k(), 500), color: p().secondary,
        width: "100%", textOverflow: "ellipsis" }}>{title()}</text>
      <view style={{ flexDirection: medium() ? "row" : "column", alignItems: medium() ? "flex-end" : "flex-start",
        justifyContent: "space-between", gap: tokens.space.text * k(), width: "100%", minWidth: 0 }}>
        <Show when={showValue()}>
          <view style={{ flexDirection: "row", alignItems: "baseline", flexShrink: 0, gap: tokens.space.text * k() }}>
            <text style={{ ...font(44, k(), 600), fontSize: valueFont(), lineHeight: 1.15, letterSpacing: -.6 * k() }}>{state().value}</text>
            <Show when={unit()}><text style={{ ...font(tokens.type.label, k(), 500), color: p().secondary }}>天</text></Show>
          </view>
        </Show>
        <Show when={showDate() && !large()}>
          <view style={{ flexDirection: "column", width: medium() && showValue() ? room() * .45 : "100%", flexShrink: 0, alignItems: medium() && showValue() ? "flex-end" : "flex-start" }}>
            <text style={{ ...font(tokens.type.caption, k()), fontSize: Math.min(12 * k(), (medium() && showValue() ? room() * .45 : room()) / (dateOnly().length * .76)), color: p().secondary }}>{dateOnly()}</text>
            <Show when={targetTime()}><text style={{ ...font(tokens.type.caption, k()), color: p().secondary }}>{targetTime()}</text></Show>
          </view>
        </Show>
      </view>
      <Show when={detail()}><text style={{ ...font(tokens.type.caption, k()), fontSize: Math.min(12 * k(), room() / (detail().length * .85)), color: p().secondary }}>{detail()}</text></Show>
      <Show when={state().kind === "unset" && !small()}><text style={{ ...font(tokens.type.caption, k()), color: p().secondary }}>在组件设置中选择目标日期</text></Show>
      <Show when={state().error}><text style={{ ...font(tokens.type.caption, k()), color: p().warning, width: "100%", textOverflow: "ellipsis" }}>{state().error}</text></Show>
      <Show when={large() && showDate()}>
        <view style={{ flexDirection: "column", gap: tokens.space.text * k() }}>
          <text style={{ ...font(tokens.type.caption, k()), color: p().secondary }}>目标日期</text>
          <text style={{ ...font(tokens.type.label, k(), 500), fontSize: Math.min(14 * k(), room() / (state().targetLabel.length * .85)), color: p().secondary }}>{state().targetLabel}</text>
        </view>
      </Show>
    </view>
  );
}

mount(() => <Countdown />);
