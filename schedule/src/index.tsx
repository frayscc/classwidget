import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings, useStorage } from "@vitrine/sdk";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { dayNumber } from "./dates";
import { defaults } from "./defaults";
import { newAnchor, validWeek, weekState } from "./weeks";
import { parseData } from "./parse";
import { resolveDay } from "./rules";
import { lessonStatus } from "./status";

function Schedule() {
  const s = useSettings(defaults), p = usePalette(s), now = useClock("minute");
  const [anchor, setAnchor] = useStorage("schedule.week-anchor.v1", newAnchor(now(), s().currentWeek));
  if (!anchor() || !validWeek(anchor().currentWeek) || !Number.isInteger(anchor().monday)) setAnchor(newAnchor(now(), validWeek(s().currentWeek) ? s().currentWeek : 15));
  setAnchor(anchor()); // Persist the initial anchor too; restarts must not re-anchor the week.
  createEffect(() => { if (validWeek(s().currentWeek) && anchor().currentWeek !== s().currentWeek) setAnchor(newAnchor(now(), s().currentWeek)); });
  const week = createMemo(() => weekState(now(), s(), anchor()), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const parsed = createMemo(() => parseData(s().dataJson));
  const day = createMemo(() => ({ n: dayNumber(now()), weekday: now().getDay() }), undefined, { equals: (a, b) => a.n === b.n });
  const resolved = createMemo(() => resolveDay(parsed().data, now(), week().parity), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const state = createMemo(() => lessonStatus(resolved().lessons, now()), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const error = () => week().kind === "invalid" ? week().message : parsed().error || resolved().error;
  const available = () => !error() && week().kind === "active";
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const small = () => size().width < 210 && size().height < 180;
  const large = () => size().width >= 210 && size().height >= 260;
  const k = () => Math.min(tokens.maxScale, size().scale);
  const typeScale = () => large() ? Math.min(1.2, size().width / 280) : k();
  const padding = () => (small() ? tokens.paddingSmall : tokens.padding) * k();
  const room = () => size().width - padding() * 2 - 2;
  const [page, setPage] = createSignal(0);
  const perPage = () => {
    const reserve = (state().current || state().next ? 140 : 100) + (resolved().source ? 18 : 0)
      + (!s().firstWeekStart && week().week !== s().currentWeek ? 18 : 0);
    return Math.max(1, Math.floor((size().height - padding() * 2 - reserve * typeScale()) / (39 * typeScale())));
  };
  const pages = () => Math.max(1, Math.ceil(resolved().lessons.length / perPage()));
  const safePage = () => Math.min(page(), pages() - 1);
  createEffect(() => { day(); setPage(0); });
  const primary = () => small() ? state().next : state().current ?? state().next;
  const statusText = () => error() ? "请检查设置" : !available() ? week().message : small() && state().current ? `上课中 · ${state().current!.subject}` : state().label;
  const title = () => !available() ? error() ? "配置无效" : week().message : primary()?.subject ?? state().label;
  const subtitle = () => !available() ? error() : primary() ? `第${primary()!.id}节 · ${primary()!.start}–${primary()!.end}` : "";
  const header = () => `周${"日一二三四五六"[day().weekday]}${week().kind === "active" ? ` · 第${week().week}周 · ${week().parity === "odd" ? "单" : "双"}周` : ""}${parsed().sample ? " · 模拟" : ""}`;
  const hint = () => state().current ? `距下课 ${state().remaining}分钟` : state().next ? `距上课 ${state().remaining}分钟` : "";
  const labelStyle = () => ({ ...font(tokens.type.caption, typeScale()), color: p().secondary, width: "100%", textOverflow: "ellipsis" as const });
  return (
    <view onWheel={e => { if (large()) setPage(Math.max(0, Math.min(pages() - 1, safePage() + ((e.deltaY ?? 0) > 0 ? 1 : -1)))); }}
      style={{ width: size().width, height: size().height, minWidth: 0, minHeight: 0, padding: padding(), borderRadius: tokens.radius * k(), border: `1px solid ${p().border}`,
        background: p().bg, color: p().text, fontFamily: tokens.fontFamily, flexDirection: "column", justifyContent: large() ? "flex-start" : "center", gap: (large() ? 6 : 3) * typeScale() }}>
      <text style={labelStyle()}>{small() ? `${state().current && !state().next ? "当前课程" : "下一节课"}${parsed().sample ? " · 模拟" : ""}` : header()}</text>
      <text style={{ ...font(large() ? tokens.type.scheduleHeading : small() ? 23 : 28, typeScale(), 600), fontSize: Math.max(primary() ? 16 * typeScale() : 1, Math.min((large() ? tokens.type.scheduleHeading : small() ? 23 : 28) * typeScale(), room() / Math.max(1, title().length * .95))),
        color: available() && state().current && !small() ? p().accent : p().text, width: "100%", textOverflow: "ellipsis" }}>{title()}</text>
      <Show when={subtitle()}><text style={labelStyle()}>{small() ? `${primary()!.start} 开始 · 第${primary()!.id}节` : subtitle()}</text></Show>
      <Show when={available()}>
        <Show when={state().current || state().next}><text style={labelStyle()}>{small() ? statusText() : [statusText(), hint()].filter(Boolean).join(" · ")}</text></Show>
        <Show when={!small() && state().current}>
          <view style={{ width: "100%", height: 3 * typeScale(), borderRadius: 2, background: p().track, flexShrink: 0 }}>
            <view style={{ width: `${state().progress * 100}%`, height: 3 * typeScale(), background: p().accent, borderRadius: 2, transition: `width ${tokens.motion}` }} />
          </view>
        </Show>
        <Show when={large()}>
          <view style={{ width: "100%", flexShrink: 0, flexDirection: "column", gap: 3 * typeScale(), marginTop: 6 * typeScale() }}>
            <For each={resolved().lessons.slice(safePage() * perPage(), (safePage() + 1) * perPage())}>{lesson => (
              <view style={{ width: "100%", height: 36 * typeScale(), flexShrink: 0, paddingHorizontal: 6 * typeScale(),
                borderRadius: 8 * typeScale(), background: state().current?.id === lesson.id ? p().track : "transparent", alignItems: "center", gap: 8 * typeScale() }}>
                <text style={{ ...font(12, typeScale(), 500), color: p().secondary, width: 24 * typeScale(), flexShrink: 0 }}>{lesson.id}</text>
                <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0 }}>
                  <text style={{ ...font(14, typeScale(), 500), color: state().current?.id === lesson.id ? p().accent : p().text, width: "100%", textOverflow: "ellipsis" }}>{lesson.subject}</text>
                  <text style={{ ...font(tokens.type.caption, typeScale()), color: p().secondary, width: "100%", textOverflow: "ellipsis" }}>{lesson.start}–{lesson.end}{lesson.note ? ` · ${lesson.note}` : ""}</text>
                </view>
              </view>
            )}</For>
          </view>
          <Show when={pages() > 1}><text onClick={() => setPage((safePage() + 1) % pages())} style={labelStyle()}>今日 {resolved().lessons.length}节 · {safePage() + 1}/{pages()} 页 · 点击翻页</text></Show>
        </Show>
      </Show>
      <Show when={large() && resolved().source}><text style={labelStyle()}>{resolved().source}</text></Show>
      <Show when={large() && !s().firstWeekStart && !error() && week().week !== s().currentWeek}><text onClick={() => setAnchor(newAnchor(now(), s().currentWeek))} style={labelStyle()}>校准本周为第{s().currentWeek}周</text></Show>
    </view>
  );
}
mount(() => <Schedule />);
