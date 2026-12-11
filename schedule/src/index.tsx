import { createEffect, createMemo, For, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings, useStorage } from "@vitrine/sdk";
import { surface } from "../../shared/surfaces";
import { cardPadding } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { defaults } from "./defaults";
import { newAnchor, validWeek, weekState } from "./weeks";
import { parseData } from "./parse";
import { resolveDay } from "./rules";
import { scheduleListLayout, listGeometry as geometry } from "./layout";
import { lessonStatus } from "./status";

function Schedule() {
  const s = useSettings(defaults), p = usePalette(s), now = useClock("minute");
  const [anchor, setAnchor] = useStorage("schedule.week-anchor.v1", newAnchor(now(), s().currentWeek));
  if (!anchor() || !validWeek(anchor().currentWeek) || !Number.isInteger(anchor().monday)) setAnchor(newAnchor(now(), validWeek(s().currentWeek) ? s().currentWeek : 15));
  setAnchor(anchor()); // Persist the initial anchor too; restarts must not re-anchor the week.
  createEffect(() => { if (validWeek(s().currentWeek) && anchor().currentWeek !== s().currentWeek) setAnchor(newAnchor(now(), s().currentWeek)); });
  const week = createMemo(() => weekState(now(), s(), anchor()), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const parsed = createMemo(() => parseData(s().dataJson));
  const resolved = createMemo(() => resolveDay(parsed().data, now(), week().parity), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const state = createMemo(() => lessonStatus(resolved().lessons, now()), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const error = () => week().kind === "invalid" ? week().message : parsed().error || resolved().error;
  const available = () => !error() && week().kind === "active";
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const compact = () => size().width < 210;
  const large = () => size().width >= 260 && size().height >= 260;
  const listLayout = createMemo(() => scheduleListLayout({ height: size().height, padding: cardPadding(compact()), count: resolved().lessons.length, current: !!state().current, next: !!state().next, source: !!resolved().source }));
  const capacity = () => listLayout().rows;
  const primary = () => compact() ? state().next ?? state().current : state().current ?? state().next;
  const title = () => !available() ? error() ? "配置无效" : compact() && week().kind === "after" ? "学期结束" : week().message : primary()?.subject ?? (compact() && state().kind === "ended" ? "课程结束" : state().label);
  const hint = () => state().current ? `距下课 ${state().remaining}分钟` : state().next ? `距上课 ${state().remaining}分钟` : state().label;
  const label = (px: number = tokens.type.caption, accent = false) => ({ ...font(px, 1, 500), color: accent ? p().accent : p().text, width: "100%", textOverflow: "ellipsis" as const });
  return <view style={{ ...surface(p(), size().width, size().height), padding: cardPadding(compact()), flexDirection: "column", justifyContent: large() ? "flex-start" : "center", gap: geometry.gap }}>
    <Show when={compact() && available() && primary()}><text style={label(tokens.type.caption)}>{state().next ? "下一节" : state().current ? "当前课" : "今日"}</text></Show>
    <text style={{ ...label(compact() ? primary() ? 28 : 20 : large() ? tokens.type.scheduleHeading : 36, true), color: error() ? p().warning : p().accent, fontWeight: 600 }}>{title()}</text>
    <Show when={available() && primary() && !large()}><text style={label(tokens.type.caption)}>{compact() ? primary()!.start : hint()}</text></Show>
    <Show when={large() && available() && (state().current || state().next)}>
      <Show when={true}><text style={{ ...label(tokens.type.status), fontWeight: 600 }}>{hint()}</text></Show>
      <Show when={state().current}><view style={{ width: "100%", height: geometry.progressHeight, background: p().track, borderRadius: 2 }}><view style={{ width: `${state().progress * 100}%`, height: geometry.progressHeight, background: p().accent, borderRadius: 2, transition: `width ${tokens.motion}` }} /></view></Show>
    </Show>
    <Show when={large() && available() && capacity() > 0}>
      <view style={{ width: "100%", flexDirection: "column", gap: geometry.rowGap, marginTop: geometry.marginTop, flexShrink: 0 }}>
        <For each={resolved().lessons.slice(0, capacity())}>{lesson => <view style={{ width: "100%", height: geometry.rowHeight, flexShrink: 0, paddingHorizontal: 8, borderRadius: tokens.radiusSmall, background: state().current?.id === lesson.id ? p().track : "transparent", flexDirection: "row", alignItems: "center", gap: 8 }}>
          <text style={{ ...font(tokens.type.caption, 1, 600), color: p().secondary, width: 32, flexShrink: 0 }}>{lesson.id}</text>
          <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0 }}><text style={label(tokens.type.body, state().current?.id === lesson.id)}>{lesson.subject}</text><text style={label(tokens.type.caption)}>{lesson.start}–{lesson.end}{lesson.note ? ` · ${lesson.note}` : ""}</text></view>
        </view>}</For>
      </view>
    </Show>
    <Show when={large() && available() && listLayout().overflow}><text style={label(tokens.type.caption)}>共{resolved().lessons.length}节 · 请增大组件</text></Show>
    <Show when={large() && resolved().source}><text style={label(tokens.type.caption)}>{resolved().source}</text></Show>

    <Show when={error() && size().height >= 200}><text style={{ ...label(tokens.type.caption), color: p().warning }}>{error()}</text></Show>
  </view>;
}
mount(() => <Schedule />);
