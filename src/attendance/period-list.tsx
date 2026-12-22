import { For, Show, createMemo, createSignal, onCleanup } from "solid-js";
import { tokens, type Palette } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { ProgressRing } from "../../shared/progress-ring";
import { defaults, platformRows, type AttendancePayload } from "./model";
import { fitPeriods } from "./periods";

type Layout = ReturnType<typeof fitPeriods>;
type Period = Layout["rows"][number];

// Only overflow tracks move. The native renderer interpolates the translation,
// so JS need only wake once per traversal. For disposes tracks on data/size changes.
function NameTrack(props: { row: Period; layout: Layout; palette: Palette }) {
  const { row, layout } = props;
  const [end, setEnd] = createSignal(false);
  const duration = Math.max(1000, Math.round(row.distance * 1000 / (row.horizontal ? 22 : 12)));
  if (row.distance > 0) {
    const pause = 2200;
    let timer: ReturnType<typeof setTimeout>;
    function reverse() {
      setEnd(atEnd => !atEnd);
      timer = setTimeout(reverse, duration + pause);
    }
    timer = setTimeout(reverse, pause);
    onCleanup(() => clearTimeout(timer));
  }
  const offset = () => end() ? -row.distance : 0;
  return <view style={{ width: row.nameWidth, height: row.viewportHeight, flexShrink: 0, overflow: "hidden" }}>
    <view style={{
      width: row.trackWidth, height: row.trackHeight, flexShrink: 0, flexDirection: "column", gap: layout.gap,
      transform: row.distance ? `translate(${row.horizontal ? offset() : 0}px, ${row.horizontal ? 0 : offset()}px)` : undefined,
      transition: row.distance ? `transform ${duration}ms linear` : undefined,
    }}>
      <For each={row.lines}>{line =>
        <view style={{ width: line.width, height: layout.chipHeight, flexShrink: 0, flexDirection: "row", gap: layout.gap }}>
          <For each={line.chips}>{chip =>
            <view style={{
              width: chip.width, height: layout.chipHeight, flexShrink: 0, borderRadius: tokens.radiusSmall,
              background: props.palette.track, flexDirection: "row", gap: 0,
              justifyContent: "center", alignItems: "center",
            }}>
              <Show when={chip.kind}>
                <text style={{ ...font(tokens.type.caption, 1, tokens.weight.medium),
                  color: props.palette.secondary }}>{chip.kind}</text>
                <view style={{ width: layout.separator, alignItems: "center" }}>
                  <view style={{ width: 1, height: tokens.space.section, background: props.palette.secondary, opacity: 0.35 }} />
                </view>
              </Show>
              <text style={{ ...font(tokens.type.caption, 1, 600), color: props.palette.text }}>{chip.name}</text>
            </view>
          }</For>
        </view>
      }</For>
    </view>
  </view>;
}

export function PeriodList(props: {
  data: AttendancePayload; settings: typeof defaults; palette: Palette; width: number; height: number; cardHeight: number;
}) {
  const p = () => props.palette;
  const layout = createMemo(() => fitPeriods(
    platformRows(props.data, props.settings.registerMode, props.settings.showNames),
    props.width, props.height, props.settings, props.cardHeight,
  ), undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const title = () => props.settings.registerMode === "late" ? "迟到" : props.settings.registerMode === "leave" ? "请假" : "考勤";
  const meta = () => props.data.expired ? "过期" : props.data.offline ? "离线" :
    props.width >= 144 && props.settings.showRatio && props.settings.showStatusText && props.data.expectedCount ? "应到 " + props.data.expectedCount : "";

  return <view style={{ width: props.width, height: props.height, flexDirection: "column", gap: layout().gap }}>
    <view style={{ flexDirection: "row", width: "100%", justifyContent: "space-between", alignItems: "center" }}>
      <text style={{ ...font(layout().headingSize, 1, 600), color: p().accent, flexShrink: 0 }}>{title()}</text>
      <Show when={meta()}>
        <text style={{ ...font(tokens.type.caption, 1, 500), color: props.data.offline || props.data.expired ? p().warning : p().secondary }}>{meta()}</text>
      </Show>
    </view>
    <view style={{ width: props.width, height: layout().bodyHeight, flexShrink: 0, flexDirection: layout().sideBySide ? "row" : "column", gap: layout().gap }}>
      <For each={layout().rows}>{(row, i) => <>
        <Show when={i() > 0}>
          <view style={{ width: layout().sideBySide ? 1 : "100%", height: layout().sideBySide ? "100%" : 1,
            background: p().track, flexShrink: 0 }} />
        </Show>
        <view style={{ width: layout().periodWidth, height: row.h, flexShrink: 0, flexDirection: "row",
          alignItems: layout().sideBySide ? "flex-start" : "center", paddingTop: layout().top, gap: layout().gap }}>
          <view style={{ width: layout().usable, flexDirection: layout().inline ? "row" : "column",
            alignItems: layout().inline ? "center" : "flex-start", gap: layout().gap }}>
            <view style={{ flexDirection: "row", gap: layout().gap, alignItems: "center", flexShrink: 0 }}>
              <text style={{ ...font(layout().titleSize, 1, 600), color: p().text }}>{row.label}</text>
              <Show when={row.value}>
                <text style={{ ...font(layout().titleSize, 1, 600),
                  color: p().secondary }}>{row.value}</text>
              </Show>
              <Show when={row.status}>
                <text style={{ ...font(tokens.type.caption, 1, 500), color: p().secondary }}>{row.status}</text>
              </Show>
            </view>
            <Show when={row.lines.length}>
              <NameTrack row={row} layout={layout()} palette={p()} />
            </Show>
          </view>
          <Show when={layout().ring && row.half.progress !== undefined}>
            <ProgressRing diameter={tokens.ringDiameter} progress={row.half.progress} label="" accent={p().accent} track={p().track} text={p().text} />
          </Show>
        </view>
      </>}</For>
    </view>
  </view>;
}
