import { usePage } from "../../shared/pages";
import { createMemo, For, Show } from "solid-js";
import { mount, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { ProgressRing } from "../../shared/progress-ring";
import { surface } from "../../shared/surfaces";
import { cardPadding, contentWidth } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import {
  attendanceGeometry,
  attendanceListLayout,
  defaults,
  entryStatusLabel,
  layoutWideRankPills,
  resolveAttendanceView,
  platformRows,
  attendancePages,
  type AttendancePayload,
} from "./model";

function Attendance() {
  const s = useSettings(defaults);
  const p = usePalette(s, "green");
  const view = createMemo(() => resolveAttendanceView(s()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const compact = () => size().width < 210 && size().height < 180;
  const wide6x2 = () => size().width >= 380 && size().height < 200;
  const wide4x2 = () => size().width >= 210 && size().width < 380 && size().height < 200;
  const large = () => size().height >= 200;
  const sideBySide = () => size().width >= 480 && size().height >= 200 && size().height < 320;
  const data = () => (s() as Record<string, unknown>)._teaching as AttendancePayload | undefined;
  const platform = () => data()?.platform === true;
  const pad = () => cardPadding(compact() || (platform() && size().height < 200));

  const stateColor = () => {
    if (p().colorful) return "#FFFFFF";
    switch (view().severity) {
      case "danger": return p().danger;
      case "warning":
      case "unset": return p().warning;
      case "ok": return p().accent;
    }
  };

  const label = (px: number = tokens.type.caption, weight: number = tokens.weight.medium, color?: string): Style => ({
    ...font(px, 1, weight),
    color: color ?? p().text,
    width: "100%",
    textOverflow: "ellipsis",
  });

  const statItems = () => {
    const v = view();
    const out: string[] = [];
    if (v.leaveCount > 0) out.push(`请假 ${v.leaveCount}`);
    if (v.lateCount > 0) out.push(`迟到 ${v.lateCount}`);
    if (v.absentCount > 0) out.push(`缺勤 ${v.absentCount}`);
    if (v.earlyCount > 0) out.push(`早退 ${v.earlyCount}`);
    return out;
  };

  const innerW = () => contentWidth(size().width, pad());
  const sideLeftW = () => Math.min(268, Math.floor(innerW() * 0.44));
  const sideRightW = () => Math.max(160, innerW() - sideLeftW() - 16);

  const list = createMemo(() => {
    const rightWidth = sideBySide() ? sideRightW() + 2 * (pad() + tokens.surfaceInset) + 2 : size().width;
    return attendanceListLayout({
      width: rightWidth,
      height: size().height,
      padding: pad(),
      count: view().entries.length,
      hasPills: sideBySide() ? false : statItems().length > 0,
      headerHeight: sideBySide() ? 0 : undefined,
      minColWidth: 210,
      maxCols: 3,
    });
  });

  const isRankMode = () => s().registerMode === "leave_rank" || s().registerMode === "late_rank";
  const rankKind = () => (s().registerMode === "late_rank" ? "late" : "leave");
  const rankTitle = () => platform() && data()?.offline && compact() ? (rankKind() === "late" ? "迟到离线" : "请假离线") : (rankKind() === "late" ? "迟到榜" : "请假榜") +
    (platform() && data()?.offline ? " · 离线" : "");
  const rankEntries = () => platform() && (!s().showNames || data()?.expired) ? [] : (rankKind() === "late" ? view().rankings.late : view().rankings.leave);
  const rankEmptyText = () => platform() && data()?.expired ? "待同步" :
    platform() && !s().showNames ? "名单隐藏" : (rankKind() === "late" ? "暂无迟到记录" : "暂无请假记录");
  const rankMeta = () => {
    const parts: string[] = [];
    if (view().rankings.daysCount > 0) parts.push(`近${view().rankings.daysCount}天`);
    if (rankEntries().length > 0) parts.push(`共${rankEntries().length}人`);
    return parts.join(" · ");
  };

  const rankList = createMemo(() =>
    attendanceListLayout({
      width: size().width,
      height: size().height,
      padding: pad(),
      count: rankEntries().length,
      hasPills: false,
      headerHeight: tokens.type.event * tokens.lineHeight + attendanceGeometry.gap,
      minColWidth: 200,
      maxCols: 4,
    })
  );

  const wideRankPills = createMemo(() =>
    layoutWideRankPills(
      rankEntries().map((r, i) => `${i + 1} ${r.name} ${r.count}次`),
      innerW(),
      size().height >= 165 ? 2 : 1,
      20,
      8,
    )
  );

  const entryColWidth = (cols: number, availW: number) =>
    cols > 1 ? Math.floor((availW - attendanceGeometry.colGap * (cols - 1)) / cols) : availW;

  const focused = () => s().registerMode === "leave" || s().registerMode === "late";
  const names = () => view().entries.filter((e) => e.status === s().registerMode).map((e) => e.name);
  const count = () => (s().registerMode === "late" ? view().lateCount : view().leaveCount);
  const visibleNames = () => {
    const maxRows = large() ? Math.max(1, Math.floor((size().height - pad() * 2 - 48) / 36)) : 1;
    const width = size().width - pad() * 2;
    const lines: string[] = [];
    for (const name of names().slice().reverse()) {
      const last = lines.length - 1;
      const next = last < 0 ? name : lines[last] + "、" + name;
      if (last >= 0 && [...next].length * 22 <= width) lines[last] = next;
      else if (lines.length < maxRows) lines.push(name);
      else break;
    }
    return lines;
  };

  // Only the native host accepts input and submits records. The widget draws
  // the current session without persisting the typed ID or receiving a roster.
  const input = () =>
    (s() as Record<string, unknown>)._rollCall as
      | { late: boolean; digits: string; feedback: string; previewName?: string; period?: "morning" | "afternoon" | "allDay" }
      | undefined;
  const narrow = () => size().width < 210;
  const keys = () =>
    narrow()
      ? [["1", "2", "3", "4"], ["5", "6", "7", "8"], ["9", "0", "退", "定"]]
      : [["1", "2", "3", "4", "5", "6"], ["7", "8", "9", "0", "退", "定"]];
  const rowHeight = () => (size().height - 2 * tokens.surfaceInset - 2) / (keys().length + 1);
  const inner = () => size().width - 2 * tokens.surfaceInset - 2;
  const header = () => {
    const a = input();
    if (!a) return "";
    if (a.feedback) return narrow() && a.feedback === "请先导入名单" ? "缺名单" : a.feedback;
    const kind = a.late ? "迟到" : "请假";
    if (narrow()) return a.digits.length > 3 ? a.digits.slice(-6) : kind + " " + (a.digits || "学号");
    return kind + " " + (a.digits ? a.digits.slice(-9) : "输入学号");
  };
  const periodLabel = () => {
    const period = input()?.period;
    if (narrow()) return period === "allDay" ? "全" : period === "morning" ? "上" : "下";
    return period === "allDay" ? "全天" : period === "morning" ? "上午" : "下午";
  };
  // The host sends at most one matching name, scoped to this unlocked card.
  const preview = () => {
    const a = input();
    if (!a?.digits || !a.previewName || a.feedback || !a.period) return "";
    const kind = a.late ? "迟到" : "请假";
    const prefix = inner() >= 255 ? periodLabel() + " " + kind + "  " : "";
    return prefix + a.digits + " " + a.previewName;
  };
  const dual = () => platform() && !isRankMode();
  const halves = createMemo(() => platformRows(data() ?? {}, s().registerMode, s().showNames));
  const title = () => s().registerMode === "late" ? "迟到" : s().registerMode === "leave" ? "请假" : "考勤";
  const unit = () => innerW() < 132;
  const pages = createMemo(() => attendancePages(dual() && !input() ? halves() : [], innerW(),
    contentWidth(size().height, pad()), focused(), s().showProgress), undefined,
    { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const page = usePage(pages);
  const current = page.current;
  const headerCell = (part: number, color: string): Style => ({
    ...font(20, 1, 600), color, width: inner() * part, textAlign: "center", textOverflow: "ellipsis",
  });
  const ringVisible = () => s().showProgress && !compact();

  const renderEntryCard = (entry: { name: string; status: "absent" | "leave" | "late" | "early"; note: string }, width: number) => (
    <view
      style={{
        width,
        height: attendanceGeometry.rowHeight,
        paddingHorizontal: 10,
        borderRadius: tokens.radiusSmall,
        background: p().track,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      }}
    >
      <text style={{ ...font(22, 1, 600), color: p().text, minWidth: 0, flexShrink: 1, textOverflow: "ellipsis" }}>
        {entry.name}
      </text>
      <text
        style={{
          ...font(tokens.type.caption, 1, 600),
          color: entry.status === "absent" ? (p().colorful ? "#FFFFFF" : p().danger) : p().secondary,
          flexShrink: 0,
        }}
      >
        {entryStatusLabel(entry.status)}{entry.note ? ` · ${entry.note}` : ""}
      </text>
    </view>
  );

  return (
    <view
      style={{
        ...surface(p(), size().width, size().height),
        padding: input() ? 0 : pad(),
        flexDirection: "column",
        justifyContent:
          input() || (!dual() && large() && (isRankMode() || view().configured))
            ? "flex-start"
            : "center",
        gap: input() ? 0 : dual() ? current().gap : attendanceGeometry.gap,
      }}
    >
      <Show
        when={input()}
        fallback={
          <Show when={dual()} fallback={
          <Show
            when={isRankMode()}
            fallback={
              <Show
                when={focused() && view().configured}
                fallback={
                  <Show
                    when={view().configured}
                    fallback={
                      <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                        <view style={{ flexDirection: "column", gap: 6, flexGrow: 1, minWidth: 0 }}>
                          <text style={label(compact() ? 20 : 24, 600, stateColor())}>未设置考勤</text>
                          <Show when={!compact()}>
                            <text style={label(tokens.type.caption, 500, p().secondary)}>
                              {large() ? "请在教学管理中设置应到人数" : "请在教学管理设置"}
                            </text>
                          </Show>
                        </view>
                        <Show when={ringVisible()}>
                          <ProgressRing diameter={tokens.ringDiameter} progress={undefined} label="" accent={stateColor()} track={p().track} text={p().text} />
                        </Show>
                      </view>
                    }
                  >
                    <Show when={compact()}>
                      <text style={label(tokens.type.caption, 600, stateColor())}>今日考勤</text>
                      <text style={{ ...font(34, 1, 600), lineHeight: tokens.displayLineHeight, color: stateColor(), width: "100%", textOverflow: "clip" }}>
                        {view().presentCount}/{view().expectedCount}
                      </text>
                      <Show when={s().showStatusText}>
                        <text style={label(tokens.type.caption, 600, stateColor())}>{view().statusText}</text>
                      </Show>
                    </Show>

                    <Show when={wide4x2()}>
                      <view style={{ width: "100%", flexDirection: "row", alignItems: "center", gap: tokens.ringGap }}>
                        <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0, gap: 4 }}>
                          <Show when={s().showStatusText}>
                            <text style={label(22, 600, stateColor())}>{view().statusText}</text>
                          </Show>
                          <view style={{ flexDirection: "row", alignItems: "baseline", gap: 4, width: "100%" }}>
                            <text style={{ ...font(48, 1, 600), lineHeight: tokens.displayLineHeight, color: stateColor(), flexShrink: 0 }}>
                              {view().presentCount}
                            </text>
                            <text style={{ ...font(22, 1, 600), color: p().secondary, flexShrink: 1, minWidth: 0, textOverflow: "ellipsis" }}>
                              /{view().expectedCount}人
                            </text>
                          </view>
                          <text style={label(tokens.type.caption, 500, p().secondary)}>{view().summaryText}</text>
                        </view>
                        <Show when={ringVisible()}>
                          <ProgressRing diameter={tokens.ringDiameter} progress={view().progress} label="" accent={stateColor()} track={p().track} text={p().text} />
                        </Show>
                      </view>
                    </Show>

                    <Show when={wide6x2()}>
                      <view style={{ width: "100%", flexDirection: "row", alignItems: "center", gap: 16 }}>
                        <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0, gap: 4 }}>
                          <Show when={s().showStatusText}>
                            <text style={label(22, 600, stateColor())}>{view().statusText}</text>
                          </Show>
                          <view style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
                            <text style={{ ...font(52, 1, 600), lineHeight: tokens.displayLineHeight, color: stateColor() }}>
                              {view().presentCount}
                            </text>
                            <text style={{ ...font(24, 1, 600), color: p().secondary }}>
                              /{view().expectedCount}人
                            </text>
                          </view>
                        </view>
                        <Show when={ringVisible()}>
                          <ProgressRing diameter={tokens.ringDiameter} progress={view().progress} label="" accent={stateColor()} track={p().track} text={p().text} />
                        </Show>
                        <view style={{ flexDirection: "column", gap: 4, flexShrink: 0, alignItems: "flex-end" }}>
                          <For each={statItems().slice(0, 3)}>
                            {(item) => <text style={{ ...font(20, 1, 600), color: p().text }}>{item}</text>}
                          </For>
                          <Show when={statItems().length === 0}>
                            <text style={{ ...font(22, 1, 600), color: stateColor() }}>全员到齐</text>
                          </Show>
                        </view>
                      </view>
                    </Show>

                    <Show when={large() && sideBySide()}>
                      <view style={{ width: "100%", flexDirection: "row", alignItems: "flex-start", gap: 16 }}>
                        <view style={{ width: sideLeftW(), flexDirection: "column", gap: 8, flexShrink: 0 }}>
                          <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}>
                            <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0, gap: 4 }}>
                              <text style={label(22, 600, stateColor())}>
                                {s().showStatusText ? `今日考勤 · ${view().statusText}` : "今日考勤"}
                              </text>
                              <view style={{ flexDirection: "row", alignItems: "baseline", gap: 4 }}>
                                <text style={{ ...font(48, 1, 600), lineHeight: tokens.displayLineHeight, color: stateColor() }}>
                                  {view().presentCount}
                                </text>
                                <text style={{ ...font(22, 1, 600), color: p().secondary }}>
                                  / {view().expectedCount}人
                                </text>
                              </view>
                            </view>
                            <Show when={ringVisible()}>
                              <ProgressRing diameter={tokens.ringDiameter} progress={view().progress} label="" accent={stateColor()} track={p().track} text={p().text} />
                            </Show>
                          </view>
                          <Show when={statItems().length > 0}>
                            <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              <For each={statItems()}>
                                {(item) => (
                                  <view style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: tokens.radiusSmall, background: p().track }}>
                                    <text style={{ ...font(tokens.type.caption, 1, 600), color: p().text }}>{item}</text>
                                  </view>
                                )}
                              </For>
                            </view>
                          </Show>
                        </view>
                        <view style={{ width: sideRightW(), flexDirection: "column", gap: attendanceGeometry.rowGap }}>
                          <Show when={s().showNames}>
                            <Show
                              when={view().entries.length > 0}
                              fallback={<text style={label(22, 500, stateColor())}>今日全员按时到齐</text>}
                            >
                              <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", rowGap: attendanceGeometry.rowGap, columnGap: attendanceGeometry.colGap }}>
                                <For each={view().entries.slice(0, list().capacity)}>
                                  {(entry) => renderEntryCard(entry, entryColWidth(list().columns, sideRightW()))}
                                </For>
                              </view>
                              <Show when={list().overflow}>
                                <text style={label(tokens.type.caption, 500, p().secondary)}>
                                  等{view().entries.length - list().capacity}人 · 请增大组件
                                </text>
                              </Show>
                            </Show>
                          </Show>
                        </view>
                      </view>
                    </Show>

                    <Show when={large() && !sideBySide()}>
                      <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                        <view style={{ flexDirection: "column", flexGrow: 1, minWidth: 0, gap: 4 }}>
                          <text style={label(24, 600, stateColor())}>
                            {s().showStatusText ? `今日考勤 · ${view().statusText}` : "今日考勤"}
                          </text>
                          <view style={{ flexDirection: "row", alignItems: "baseline", gap: 6 }}>
                            <text style={{ ...font(52, 1, 600), lineHeight: tokens.displayLineHeight, color: stateColor() }}>
                              {view().presentCount}
                            </text>
                            <text style={{ ...font(24, 1, 600), color: p().secondary }}>
                              / {view().expectedCount} 人
                            </text>
                          </view>
                        </view>
                        <Show when={ringVisible()}>
                          <ProgressRing diameter={tokens.ringDiameter} progress={view().progress} label="" accent={stateColor()} track={p().track} text={p().text} />
                        </Show>
                      </view>

                      <Show when={statItems().length > 0}>
                        <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                          <For each={statItems()}>
                            {(item) => (
                              <view style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: tokens.radiusSmall, background: p().track }}>
                                <text style={{ ...font(tokens.type.caption, 1, 600), color: p().text }}>{item}</text>
                              </view>
                            )}
                          </For>
                        </view>
                      </Show>

                      <Show when={s().showNames}>
                        <Show
                          when={view().entries.length > 0}
                          fallback={<text style={label(22, 500, stateColor())}>今日全员按时到齐</text>}
                        >
                          <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", rowGap: attendanceGeometry.rowGap, columnGap: attendanceGeometry.colGap }}>
                            <For each={view().entries.slice(0, list().capacity)}>
                              {(entry) => renderEntryCard(entry, entryColWidth(list().columns, innerW()))}
                            </For>
                          </view>
                          <Show when={list().overflow}>
                            <text style={label(tokens.type.caption, 500, p().secondary)}>
                              等{view().entries.length - list().capacity}人 · 请增大组件
                            </text>
                          </Show>
                        </Show>
                      </Show>
                    </Show>
                  </Show>
                }
              >
                <text style={label(compact() ? 20 : 26, 600, count() ? p().warning : p().accent)}>
                  {s().registerMode === "late" ? "迟到" : "请假"} {count()}人
                </text>
                <Show when={s().showNames && names().length > 0}>
                  <For each={visibleNames()}>
                    {(name) => <text style={label(22, 600)}>{name}</text>}
                  </For>
                </Show>
                <Show when={!compact() && !count()}>
                  <text style={label(20, 500, p().secondary)}>
                    {s().showStatusText ? "解锁后点此登记" : "暂无登记"}
                  </text>
                </Show>
              </Show>
            }
          >
            <Show when={compact()}>
              <text style={label(tokens.type.caption, 600, p().accent)}>{rankTitle()}</text>
              <Show
                when={rankEntries()[0]}
                fallback={<text style={label(20, 500, p().secondary)}>{rankEmptyText()}</text>}
              >
                {(top) => (
                  <>
                    <text style={label(22, 600)}>{top().name}</text>
                    <text style={label(20, 600, p().warning)}>{top().count}次</text>
                  </>
                )}
              </Show>
            </Show>

            <Show when={wide4x2() || wide6x2()}>
              <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <text style={{ ...font(22, 1, 600), color: p().accent, flexShrink: 0 }}>{rankTitle()}</text>
                <Show when={rankMeta()}>
                  <text style={{ ...font(20, 1, 500), color: p().secondary, minWidth: 0, flexShrink: 1, textOverflow: "ellipsis" }}>
                    {rankMeta()}
                  </text>
                </Show>
              </view>
              <Show
                when={rankEntries().length > 0}
                fallback={<text style={label(20, 500, p().secondary)}>{rankEmptyText()}</text>}
              >
                <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                  <For each={wideRankPills().visible}>
                    {(item, idx) => (
                      <view
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 4,
                          borderRadius: tokens.radiusSmall,
                          background: idx() === 0 ? p().chipAccentBg : p().track,
                        }}
                      >
                        <text style={{ ...font(20, 1, 600), color: idx() === 0 ? p().chipAccentFg : p().text }}>
                          {item}
                        </text>
                      </view>
                    )}
                  </For>
                  <Show when={wideRankPills().overflow > 0}>
                    <view style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: tokens.radiusSmall, background: p().track }}>
                      <text style={{ ...font(20, 1, 600), color: p().secondary }}>+{wideRankPills().overflow}</text>
                    </view>
                  </Show>
                </view>
              </Show>
            </Show>

            <Show when={large()}>
              <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                <text style={{ ...font(26, 1, 600), color: p().accent, flexShrink: 0 }}>{rankTitle()}</text>
                <Show when={rankMeta()}>
                  <text style={{ ...font(20, 1, 500), color: p().secondary, minWidth: 0, flexShrink: 1, textOverflow: "ellipsis" }}>
                    {rankMeta()}
                  </text>
                </Show>
              </view>
              <Show
                when={rankEntries().length > 0}
                fallback={<text style={label(22, 500, p().secondary)}>{rankEmptyText()}</text>}
              >
                <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", rowGap: attendanceGeometry.rowGap, columnGap: attendanceGeometry.colGap }}>
                  <For each={rankEntries().slice(0, rankList().capacity)}>
                    {(item, idx) => (
                      <view
                        style={{
                          width: entryColWidth(rankList().columns, innerW()),
                          height: attendanceGeometry.rowHeight,
                          paddingHorizontal: 12,
                          borderRadius: tokens.radiusSmall,
                          background: idx() === 0 ? p().chipAccentBg : p().track,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <text
                          style={{
                            ...font(22, 1, 600),
                            color: idx() === 0 ? p().chipAccentFg : p().text,
                            minWidth: 0,
                            flexShrink: 1,
                            textOverflow: "ellipsis",
                          }}
                        >
                          {idx() + 1}. {item.name}
                        </text>
                        <text
                          style={{
                            ...font(20, 1, 600),
                            color: idx() === 0 ? p().chipAccentFg : p().warning,
                            flexShrink: 0,
                          }}
                        >
                          {item.count}次
                        </text>
                      </view>
                    )}
                  </For>
                </view>
                <Show when={rankList().overflow}>
                  <text style={label(tokens.type.caption, 500, p().secondary)}>
                    还有 {rankEntries().length - rankList().capacity} 人 · 请增大组件
                  </text>
                </Show>
              </Show>
            </Show>
          </Show>
          }>
            <view style={{ flexDirection: "row", width: "100%", alignItems: "center", justifyContent: "space-between" }}>
              <text style={{ ...font(current().size, 1, 600), color: p().accent }}>{title()}</text>
              <Show when={page.indicator() && (!unit() || (!data()?.offline && !data()?.expired))}>
                <text style={{ ...font(20, 1, 500), color: p().secondary, flexShrink: 1, minWidth: 0 }}>{page.indicator()}</text>
              </Show>
              <Show when={data()?.expired || data()?.offline || (!unit() && s().showStatusText && !!data()?.expectedCount)}>
                <text style={{ ...font(20, 1, 500), color: data()?.offline ? p().warning : p().secondary }}>
                  {data()?.expired ? "过期" : data()?.offline ? "离线" : "应到 " + data()?.expectedCount}
                </text>
              </Show>
            </view>
            <For each={current().halves}>
              {(row) => (
                <view style={{ width: "100%", flexDirection: "row", alignItems: "center", gap: tokens.space.small }}>
                  <view style={{ flexDirection: "column", flex: 1, minWidth: 0, gap: tokens.space.tight }}>
                    <view style={{ width: "100%", flexDirection: "row", gap: tokens.space.small, alignItems: "center" }}>
                      <text style={{ ...font(current().size, 1, 600), color: p().secondary }}>{unit() ? row.label[0] : row.label}</text>
                      <text style={{ ...font(current().size, 1, 600), color: row.warning ? p().warning : p().accent }}>
                        {unit() && row.value.includes("/") ? row.value.split("/")[0] + "人" : row.value}
                      </text>
                      <Show when={row.inline || (!unit() && s().showStatusText && row.detail && innerW() >= 218)}>
                        <text style={{ ...font(20, 1, 500), color: row.inline.startsWith("迟到") && !p().colorful ? p().danger : row.inline.startsWith("请假") ? p().warning : row.inline ? p().text : p().secondary, flexShrink: 1, minWidth: 0, textOverflow: "ellipsis" }}>
                          {row.inline || (innerW() >= 310 ? row.detail.replace("假", "请假").replace("迟", "迟到") : row.detail)}
                        </text>
                      </Show>
                    </view>
                    <For each={row.detailLines}>{line =>
                      <view style={{ flexDirection: "row", gap: 8, width: "100%" }}>
                        <Show when={line.label}>
                          <text style={{ ...font(20, 1, 600), color: line.label === "迟到" && !p().colorful ? p().danger : p().warning }}>{line.label}</text>
                        </Show>
                        <text style={{ ...font(20, 1, 500), color: p().text }}>{line.names}</text>
                      </view>
                    }</For>
                  </view>
                  <Show when={current().ring && row.progress !== undefined}>
                    <ProgressRing diameter={tokens.ringDiameter} progress={row.progress} label="" accent={p().accent} track={p().track} text={p().text} />
                  </Show>
                </view>
              )}
            </For>
            <For each={current().extras}>{line =>
              <>
                <text style={label(20, 600, p().warning)}>{line.label}</text>
                <text style={label(20, 500)}>{line.names}</text>
              </>
            }</For>
          </Show>
        }
      >
        <view style={{ width: inner(), height: rowHeight(), flexDirection: "row", alignItems: "center" }}>
          <Show when={input()?.period} fallback={<>
          <view style={{ width: inner() * 0.75, paddingLeft: narrow() ? 8 : 14 }}>
            <text style={label(20, 600, p().accent)}>{header()}</text>
          </view>
          <view style={{ width: inner() * 0.25, alignItems: "center", justifyContent: "center" }}>
            <text style={{ ...font(22, 1, 600), color: p().secondary }}>×</text>
          </view>
          </>}>
            <Show when={input()?.feedback || preview()} fallback={
              <>
                <text style={headerCell(0.25, p().accent)}>{periodLabel()}</text>
                <text style={headerCell(0.25, p().warning)}>{input()?.late ? narrow() ? "迟" : "迟到" : narrow() ? "假" : "请假"}</text>
                <text style={headerCell(0.34, p().text)}>{input()?.digits?.slice(narrow() ? -3 : -6) || (narrow() ? "号" : "学号")}</text>
              </>
            }>
              <text style={headerCell(0.84, p().accent)}>{input()?.feedback || preview()}</text>
            </Show>
            <text style={headerCell(0.16, p().secondary)}>×</text>
          </Show>
        </view>
        <For each={keys()}>
          {(row) => (
            <view style={{ width: inner(), height: rowHeight(), flexDirection: "row" }}>
              <For each={row}>
                {(key) => (
                  <view style={{ width: inner() / row.length, height: rowHeight(), padding: 2 }}>
                    <view
                      style={{
                        flexGrow: 1,
                        justifyContent: "center",
                        alignItems: "center",
                        borderRadius: tokens.radiusSmall,
                        background: key === "定" ? p().chipAccentBg : p().track,
                      }}
                    >
                      <text
                        style={{
                          ...font(20, 1, 600),
                          color: key === "定" ? p().chipAccentFg : key === "退" ? p().warning : p().text,
                        }}
                      >
                        {key === "定" ? (size().width < 320 ? "✓" : "确认") : key === "退" ? "←" : key}
                      </text>
                    </view>
                  </view>
                )}
              </For>
            </view>
          )}
        </For>
      </Show>
    </view>
  );
}

mount(() => <Attendance />);
