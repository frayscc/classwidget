import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { mount, useClock, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { tokens } from "../../shared/design-tokens";
import { cardPadding, contentWidth } from "../../shared/layout";
import { surface } from "../../shared/surfaces";
import { usePalette } from "../../shared/theme";
import { font } from "../../shared/typography";
import { clockLayout, parts } from "./model";

function FlipClock() {
  const settings = useSettings({ theme: "auto", showSeconds: false, animate: true });
  const p = usePalette(settings, "teal");
  const size = useResponsive({ square: [280, 280], wide: [424, 208], tall: [280, 424] });
  const padding = () => cardPadding(size().height < 200);
  const seconds = createMemo(() => settings().showSeconds === true);
  // A settings change disposes the old SDK timer before creating the new one.
  const clock = createMemo(() => useClock(seconds() ? "second" : "minute"));
  const metrics = createMemo(() => clockLayout(contentWidth(size().width, padding()),
    contentWidth(size().height, padding()), seconds()));
  const digits = createMemo(() => parts(clock()(), seconds()));
  const [turn, setTurn] = createSignal<{ old: string[]; opening: boolean }>();
  let previous = digits();
  let last = clock()().getTime();
  createEffect(() => {
    const time = clock()().getTime();
    const unit = seconds() ? 1000 : 60000;
    const old = previous;
    previous = digits();
    const adjacent = Math.floor(time / unit) - Math.floor(last / unit) === 1;
    last = time;
    // Never replay missed pages on wake, settings changes or wall-clock jumps.
    if (!settings().animate || old.length !== previous.length || !adjacent) {
      setTurn(undefined);
      return;
    }
    setTurn({ old, opening: false });
    const open = setTimeout(() => setTurn({ old, opening: true }), tokens.flipHalfMs);
    const done = setTimeout(() => setTurn(undefined), 2 * tokens.flipHalfMs + 15);
    onCleanup(() => { clearTimeout(open); clearTimeout(done); });
  });

  function Separator() {
    const dot = (): Style => ({ height: metrics().dot, width: metrics().dot,
      borderRadius: metrics().dot, background: p().accent });
    return <view style={{ width: metrics().separator, gap: metrics().dot * 2,
      flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
      <view style={dot()} /><view style={dot()} />
    </view>;
  }

  function Pair(props: { index: number }) {
    const value = createMemo(() => digits()[props.index]);
    const before = () => turn()?.old[props.index] ?? value();
    const active = () => value() !== before();
    const half = () => metrics().h / 2;
    const face = (lower = false): Style => ({
      position: "absolute", top: lower ? -half() : 0, left: 0,
      width: metrics().w, height: metrics().h, alignItems: "center", justifyContent: "center",
      background: p().flipFace,
    });
    const text = (): Style => ({ ...font(metrics().digit, 1, tokens.weight.semibold),
      lineHeight: tokens.displayLineHeight, color: p().flipDigit });
    const clip = (lower: boolean): Style => ({ position: "absolute", left: 0,
      top: lower ? half() : 0, height: half(), width: metrics().w, overflow: "hidden" });

    // The transform pivots at the centre of the full board. Only one clipped
    // half is drawn inside it. Native interpolation needs no JS frame loop.
    function Leaf({ lower }: { lower: boolean }) {
      const expanded = () => lower ? turn()?.opening : !active();
      return <view style={{ position: "absolute", inset: 0, opacity: active() ? 1 : 0,
        transform: expanded() ? "scaleY(1)" : "scaleY(0.001)",
        transition: active() ? "transform " + tokens.flipHalfMs + (lower ? "ms ease-out" : "ms ease-in") : undefined }}>
        <Show when={active()}>
          <view style={clip(lower)}>
            <view style={face(lower)}><text style={text()}>{lower ? value() : before()}</text></view>
          </view>
        </Show>
      </view>;
    }
    return <view style={{ width: metrics().w, height: metrics().h, flexShrink: 0, overflow: "hidden",
      borderRadius: metrics().h > 180 ? tokens.radius : tokens.radiusSmall }}>
      <view style={face()}><text style={text()}>{value()}</text></view>
      <Show when={active()}>
        <view style={clip(true)}><view style={face(true)}><text style={text()}>{before()}</text></view></view>
      </Show>
      <Leaf lower={false} /><Leaf lower={true} />
      <view style={{ position: "absolute", top: half(), left: 0, width: metrics().w, height: half(),
        background: p().flipDigit, opacity: 0.06 }} />
      <view style={{ position: "absolute", left: 0, top: half() - 1, width: metrics().w,
        height: 2, background: p().bg, opacity: 0.72 }} />
    </view>;
  }

  return <view style={{ ...surface(p(), size().width, size().height), padding: padding(),
    flexDirection: "row", alignItems: "center", justifyContent: "center" }}>
    <Pair index={0} /><Separator /><Pair index={1} />
    <Show when={seconds()}><Separator /><Pair index={2} /></Show>
  </view>;
}
mount(() => <FlipClock />);
