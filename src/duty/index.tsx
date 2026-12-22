import { createMemo, For, Show } from "solid-js";
import { mount, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { surface } from "../../shared/surfaces";
import { cardPadding, contentWidth } from "../../shared/layout";
import { classroomHeading, tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import {
  defaults,
  dutyGeometry,
  dutyListLayout,
  layoutWideChips,
  resolveDutyView,
  memberGrid,
} from "./model";

function Duty() {
  const s = useSettings(defaults);
  const p = usePalette(s, "orange");
  const view = createMemo(() => resolveDutyView(s()), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const compact = () => size().width < 210 && size().height < 180;
  const wide = () => size().width >= 210 && size().height < 200;
  const large = () => size().height >= 200;
  const pad = () => !isSkipRank() && size().height < 200 && size().width >= 210
    ? (size().width < 300 ? tokens.space.small : tokens.space.group) : cardPadding(compact());

  const label = (px: number = tokens.type.caption, weight: number = tokens.weight.medium, accent = false): Style => ({
    ...font(px, 1, weight),
    color: accent ? p().accent : p().text,
    width: "100%",
    textOverflow: "ellipsis",
  });

  const isSkipRank = () => s().displayMode === "skip_rank";
  const roles = () => large() && s().showRoles && !view().flexible;
  const headerSize = () => classroomHeading(size().height);
  const grid = createMemo(() => {
    const height = contentWidth(size().height, pad()) - Math.ceil(headerSize() * tokens.lineHeight) - tokens.space.tight;
    const result = memberGrid(view(), roles(), s().showLeaderCounts, contentWidth(size().width, pad()), height);
    const room = height - result.rows.length * (result.rowHeight + result.gap) + result.gap;
    return { ...result, showFooter: large() && s().showNext && view().nextText && !result.overflow && room >= 29 };
  });

  const rankList = createMemo(() =>
    dutyListLayout({
      width: size().width,
      height: size().height,
      padding: pad(),
      count: view().skipRanking.length,
      hasNext: false,
      mode: "rank",
    })
  );

  const wideRows = () => (size().height >= 165 ? 2 : 1);
  const wideRankPills = createMemo(() =>
    layoutWideChips(
      view().skipRanking.map((r, i) => `${i + 1} ${r.name} ${r.count}次`),
      contentWidth(size().width, pad()),
      wideRows(),
      20,
      dutyGeometry.chipGap,
    )
  );

  const colWidth = (cols: number, colGap: number) => {
    const inner = contentWidth(size().width, pad());
    return cols > 1 ? Math.floor((inner - colGap * (cols - 1)) / cols) : inner;
  };

  const headerMeta = () =>
    [s().showGroup ? view().groupName : "", view().isOverride ? "临时" : ""].filter(Boolean).join(" · ");

  // Host-owned in-card skip-duty registration keypad (same coordinate grid as roll_call::hit).
  const skipInput = () =>
    (s() as Record<string, unknown>)._dutySkip as { digits: string; feedback: string } | undefined;
  const narrow = () => size().width < 210;
  const keys = () =>
    narrow()
      ? [["1", "2", "3", "4"], ["5", "6", "7", "8"], ["9", "0", "退", "定"]]
      : [["1", "2", "3", "4", "5", "6"], ["7", "8", "9", "0", "退", "定"]];
  const inner = () => size().width - 2 * tokens.surfaceInset - 2;
  const rowHeight = () => (size().height - 2 * tokens.surfaceInset - 2) / (keys().length + 1);
  const skipHeader = () => {
    const a = skipInput();
    if (!a) return "";
    if (a.feedback) return narrow() && a.feedback === "请先导入名单" ? "缺名单" : a.feedback;
    if (narrow()) return a.digits.length > 3 ? a.digits.slice(-6) : "逃值日 " + (a.digits || "学号");
    return "逃值日 " + (a.digits ? a.digits.slice(-9) : "输入学号");
  };

  return (
    <view
      style={{
        ...surface(p(), size().width, size().height),
        padding: skipInput() ? 0 : pad(),
        flexDirection: "column",
        justifyContent:
          skipInput() || (large() && (isSkipRank() || (view().configured && !view().isRestDay)))
            ? "flex-start"
            : "center",
        gap: skipInput() ? 0 : isSkipRank() ? dutyGeometry.gap : tokens.space.tight,
      }}
    >
      <Show
        when={!skipInput()}
        fallback={
          <>
            <view style={{ width: inner(), height: rowHeight(), flexDirection: "row", alignItems: "center" }}>
              <view style={{ width: inner() * 0.75, paddingLeft: narrow() ? 8 : 14 }}>
                <text style={label(20, 600, true)}>{skipHeader()}</text>
              </view>
              <view style={{ width: inner() * 0.25, alignItems: "center", justifyContent: "center" }}>
                <text style={{ ...font(22, 1, 600), color: p().secondary }}>×</text>
              </view>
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
          </>
        }
      >
        <Show
          when={!isSkipRank()}
          fallback={
            <>
              <Show when={compact()}>
                <text style={label(tokens.type.caption, 600, true)}>逃值日榜</text>
                <Show
                  when={view().skipRanking[0]}
                  fallback={<text style={{ ...label(20, 500), color: p().secondary }}>暂无逃值日记录</text>}
                >
                  {(top) => (
                    <>
                      <text style={label(22, 600)}>{top().name}</text>
                      <text style={{ ...label(20, 600), color: p().warning }}>{top().count}次</text>
                    </>
                  )}
                </Show>
              </Show>

              <Show when={wide()}>
                <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <text style={{ ...font(22, 1, 600), color: p().accent, flexShrink: 0 }}>逃值日榜</text>
                  <Show when={view().skipRanking.length > 0}>
                    <text style={{ ...font(20, 1, 500), color: p().secondary, flexShrink: 0 }}>
                      共{view().skipRanking.length}人
                    </text>
                  </Show>
                </view>
                <Show
                  when={view().skipRanking.length > 0}
                  fallback={<text style={{ ...label(20, 500), color: p().secondary }}>暂无逃值日记录</text>}
                >
                  <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", gap: dutyGeometry.chipGap }}>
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
                  <text style={{ ...font(26, 1, 600), color: p().accent, flexShrink: 0 }}>逃值日榜</text>
                  <Show when={view().skipRanking.length > 0}>
                    <text style={{ ...font(20, 1, 500), color: p().secondary, flexShrink: 0 }}>
                      共{view().skipRanking.length}人
                    </text>
                  </Show>
                </view>
                <Show
                  when={view().skipRanking.length > 0}
                  fallback={<text style={{ ...label(22, 500), color: p().secondary }}>暂无逃值日记录</text>}
                >
                  <view style={{ width: "100%", flexDirection: "row", flexWrap: "wrap", rowGap: dutyGeometry.rowGap, columnGap: dutyGeometry.colGap }}>
                    <For each={view().skipRanking.slice(0, rankList().capacity)}>
                      {(item, idx) => (
                        <view
                          style={{
                            width: colWidth(rankList().columns, dutyGeometry.colGap),
                            height: dutyGeometry.rowHeight,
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
                    <text style={{ ...label(tokens.type.caption, 500), color: p().secondary }}>
                      还有 {view().skipRanking.length - rankList().capacity} 人 · 请增大组件
                    </text>
                  </Show>
                </Show>
              </Show>
            </>
          }
        >
          <Show
            when={view().configured}
            fallback={
              <view style={{ flexDirection: "column", gap: 6, width: "100%" }}>
                <text style={{ ...label(compact() ? 20 : 24, 600), color: p().warning }}>未设置值日</text>
                <Show when={!compact()}>
                  <text style={{ ...label(tokens.type.caption, 500), color: p().secondary }}>
                    {large() ? "请在教学管理中添加值日排班" : "请在教学管理中设置"}
                  </text>
                </Show>
              </view>
            }
          >
            <Show
              when={!view().isRestDay}
              fallback={
                <view style={{ flexDirection: "column", gap: 6, width: "100%" }}>
                  <text style={label(compact() ? 20 : 26, 600, true)}>今日休息</text>
                  <Show when={s().showNext && view().nextText}>
                    <text style={{ ...label(compact() ? 20 : 22, 500), color: p().secondary }}>
                      {compact() ? view().nextText : `下次: ${view().nextText}`}
                    </text>
                  </Show>
                </view>
              }
            >
              <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 4 }}>
                <text style={{ ...font(headerSize(), 1, 600), color: p().accent, flexShrink: 0 }}>值日</text>
                <Show when={headerMeta() || (compact() && grid().overflow)}>
                  <text style={{ ...font(20, 1, 500), color: p().secondary, minWidth: 0, flexShrink: 1, textOverflow: "ellipsis" }}>
                    {compact() ? (grid().overflow && contentWidth(size().width,pad()) < 120 ? "+" + grid().overflow : view().isOverride ? "临时" : "") : headerMeta()}
                  </text>
                </Show>
              </view>
              <Show when={grid().count} fallback={<text style={label(20, 500)}>待安排</text>}>
                <view style={{ width: "100%", flexDirection: "column", gap: grid().gap }}>
                  <For each={grid().rows}>{row =>
                    <view style={{ width: "100%", flexDirection: "row", gap: grid().gap }}>
                      <For each={row}>{member =>
                        <view style={{ width: member.width, flexDirection: "row", gap: grid().gap, alignItems: "center" }}>
                          <Show when={member.heading}>
                            <text style={{ ...font(20, 1, 600), color: p().secondary, maxWidth: "40%", textOverflow: "ellipsis" }}>{member.heading}</text>
                          </Show>
                          {/* The host resolves this target from its native scene and checks the unlock session. */}
                          <view data-duty-id={member.id} onClick={() => {}}
                            style={{ paddingHorizontal: grid().inset, height: grid().rowHeight, flexGrow: 1, minWidth: 0,
                              borderRadius: roles() ? 8 : tokens.radiusSmall, flexDirection: "row",
                              alignItems: "center", gap: Math.min(grid().gap, 4),
                              background: member.isLeader ? p().chipAccentBg : p().track }}>
                            <text style={{ ...font(grid().size, 1, 600), textOverflow: "ellipsis", minWidth: 0,
                              flexShrink: 1, color: member.isLeader ? p().chipAccentFg : p().text }}>{member.name}</text>
                            <Show when={member.badge}>
                              <view style={{ width: member.badgeWidth, height: 19, borderRadius: tokens.radiusBadge,
                                flexShrink: 0, alignSelf: "center", alignItems: "center", justifyContent: "center",
                                background: member.isLeader ? p().chipAccentFg : p().chipAccentBg }}>
                                <text style={{ ...font(tokens.type.dutyBadge, 1, 600), lineHeight: tokens.displayLineHeight,
                                  color: member.isLeader ? p().chipAccentBg : p().chipAccentFg }}>{member.badge}</text>
                              </view>
                            </Show>
                          </view>
                        </view>
                      }</For>
                    </view>
                  }</For>
                </view>
              </Show>
              <Show when={grid().showFooter}>
                <text style={label(20, 500)}>下次: {view().nextText}</text>
              </Show>
            </Show>
          </Show>
        </Show>
      </Show>
    </view>
  );
}

mount(() => <Duty />);
