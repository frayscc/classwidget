import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { mount, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { tokens } from "../../shared/design-tokens";
import { contentWidth, cardPadding } from "../../shared/layout";
import { surface } from "../../shared/surfaces";
import { usePalette } from "../../shared/theme";
import { font } from "../../shared/typography";
import { grid, monogram, tiles, type Shortcut } from "./model";

function Shortcuts() {
  const settings = useSettings({ theme: "auto", showNames: true, _shortcuts: [] as Shortcut[] });
  const p = usePalette(settings);
  const size = useResponsive({ square: [280, 280], wide: [424, 280], tall: [136, 280] });
  const items = createMemo(() => tiles(settings()._shortcuts),
    undefined, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  const glyphs = () => items().some(item => !!item.glyph);
  const padding = () => glyphs()
    ? (size().height < 200 ? tokens.space.small : tokens.space.group)
    : (size().width < 200 ? tokens.space.group : cardPadding(size().height < 200));
  const layout = createMemo(() => grid(contentWidth(size().width, padding()),
    contentWidth(size().height, padding()), items().length, settings().showNames, glyphs()));
  const [page, setPage] = createSignal(0);
  const capacity = createMemo(() => layout().capacity);
  createEffect(() => { items(); capacity(); setPage(0); });
  const rows = createMemo(() => {
    const start = page() * capacity();
    const visible = items().slice(start, start + capacity());
    return Array.from({ length: Math.ceil(visible.length / layout().columns) }, (_, i) =>
      visible.slice(i * layout().columns, (i + 1) * layout().columns));
  });
  const label = (): Style => ({ ...font(tokens.type.caption, 1, tokens.weight.semibold),
    color: p().text, textAlign: "center", textOverflow: "ellipsis", width: "100%" });

  function Icon(props: { kind: Shortcut["kind"]; side: number; glyph?: string }) {
    const mark = createMemo(() => monogram(props.glyph ?? "", props.side));
    // Outlined fronts stay distinct on a card in the same accent.
    const invert = () => p().colorful && props.kind !== "folder";
    const ink = () => invert() ? p().iconText : p().iconFace;
    const paper = () => invert() ? p().iconFace : p().iconText;
    const web = () => props.kind === "web";
    const top = () => mark().top * 64 / props.side;
    const face = () => mark().face * 64 / props.side;
    return <view style={{ width: props.side, height: props.side, flexShrink: 0 }}>
      <svg width={props.side} height={props.side} viewBox="0 0 64 64"
        style={{ width: props.side, height: props.side, flexShrink: 0 }}>
        <Show when={props.kind === "app"}>
          <rect x={5} y={5} width={25} height={25} rx={7} fill={ink()} />
          <rect x={34} y={5} width={25} height={25} rx={7} fill={ink()} fillOpacity={.65} />
          <rect x={5} y={34} width={25} height={25} rx={7} fill={ink()} fillOpacity={.8} />
          <rect x={34} y={34} width={25} height={25} rx={7} fill={ink()} />
        </Show>
        <Show when={props.kind === "computer"}>
          <rect x={4} y={8} width={56} height={38} rx={6} fill={ink()} />
          <rect x={8} y={12} width={48} height={30} rx={3} fill={paper()} fillOpacity={.95} />
          <path d="M8 36 L56 15 V39 Q56 42 53 42 H11 Q8 42 8 39 Z" fill={ink()} fillOpacity={.25} />
          <path d="M27 46 H37 L39 53 H47 Q50 53 50 57 H14 Q14 53 17 53 H25 Z" fill={ink()} />
        </Show>
        <Show when={props.kind === "recycle"}>
          <path d="M10 15 H54 L50 54 Q49 59 44 59 H20 Q15 59 14 54 Z" fill={ink()} fillOpacity={.9} />
          <path d="M26 11 V7 H38 V11 M9 12 H55" stroke={ink()} strokeWidth={5} strokeLinecap="round" fill="none" />
          <path d="M23 25 L25 48 M32 25 V48 M41 25 L39 48" stroke={paper()} strokeWidth={3} strokeLinecap="round" fill="none" />
        </Show>
        <Show when={props.kind === "folder"}>
          <path d={`M3 ${top()+6} V${top()*.62} Q3 ${top()*.25} 10 ${top()*.25} H22 Q25 ${top()*.25} 28 ${top()*.44} L31 ${top()*.57} H54 Q61 ${top()*.57} 61 ${top()*.9} V${top()+8} Z`}
            fill={p().iconBack} />
          <rect x={8} y={top()*.77} width={48} height={face()*.65} rx={4} fill={paper()} />
          <rect x={3} y={top()} width={58} height={face()} rx={7} fill={ink()}
            stroke={p().colorful ? p().iconBack : "none"} strokeWidth={1.5} />
        </Show>
        <Show when={web()}>
          <rect x={3} y={top()*.27} width={58} height={face()+top()*.73} rx={7} fill={ink()} />
          <rect x={6} y={top()} width={52} height={face() - (props.side < 60 ? 1.5 : 3)} rx={4} fill={paper()} />
          <circle cx={11} cy={top()*.65} r={1.8} fill={paper()} />
          <circle cx={17} cy={top()*.65} r={1.8} fill={paper()} />
          <rect x={25} y={top()*.65-1.6} width={29} height={3.2} rx={1.6} fill={paper()} fillOpacity={.72} />
          <Show when={!props.glyph}>
            <circle cx={32} cy={38} r={13} fill="none" stroke={ink()} strokeWidth={2.4} />
            <path d="M19 38 H45 M32 25 C23 32 23 44 32 51 C41 44 41 32 32 25" stroke={ink()} strokeWidth={2} fill="none" />
          </Show>
        </Show>
      </svg>
      <Show when={props.glyph}>
        <view style={{ position: "absolute", left: 0, top: mark().top - (web() ? props.side * (props.side < 60 ? .75 : 1.5) / 64 : 0),
          width: props.side, height: mark().face, flexDirection: "column", alignItems: "center", justifyContent: "center" }}>
          <For each={mark().lines}>{line =>
            <text style={{ ...font(mark().size, 1, tokens.weight.semibold), color: web() ? ink() : paper(),
              flexShrink: 0, textAlign: "center", lineHeight: 1, letterSpacing: 0, textShadow: "none",
              width: Math.ceil(mark().size * Array.from(line).length * 1.1),
              transform: `scaleX(${mark().scaleX})` }}>{line}</text>
          }</For>
        </view>
      </Show>
    </view>;
  }

  function Tile({ item }: { item: Shortcut }) {
    const [hover, setHover] = createSignal(false);
    // The native host resolves the approved target; the SDK never opens it.
    return <view data-shortcut-id={item.id} onClick={() => {}}
      onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
      style={{ width: layout().w, height: layout().h, flexDirection: "column", flexShrink: 0,
        alignItems: "center", justifyContent: "center", gap: layout().gap,
        background: hover() ? p().track : "transparent", borderRadius: tokens.radiusSmall }}>
      <Show when={item.icon} fallback={<Icon kind={item.kind} glyph={item.glyph} side={layout().icon} />}>
        <image src={item.icon!} objectFit="contain"
          style={{ width: layout().icon, height: layout().icon, flexShrink: 0 }} />
      </Show>
      <Show when={settings().showNames}><text style={label()}>{item.label}</text></Show>
    </view>;
  }

  function Arrow({ step }: { step: number }) {
    return <view onClick={() => setPage(i => (i + step + layout().pages) % layout().pages)}
      style={{ width: size().width < 200 ? 22 : layout().footer, height: layout().footer, borderRadius: tokens.radiusSmall,
        alignItems: "center", justifyContent: "center", background: p().track }}>
      <svg width={20} height={20} viewBox="0 0 20 20" style={{ width: 20, height: 20 }}>
        <path d={step < 0 ? "M13 4 L7 10 L13 16" : "M7 4 L13 10 L7 16"} fill="none"
          stroke={p().accent} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </view>;
  }

  return <view style={{ ...surface(p(), size().width, size().height), padding: padding(),
    flexDirection: "column", alignItems: "center", justifyContent: "center", gap: layout().gap }}>
    <Show when={items().length} fallback={
      <view style={{ width: "100%", flexDirection: "column", alignItems: "center", gap: tokens.space.small }}>
        <Icon kind="folder" side={tokens.type.counterCompact} />
        <text style={label()}>{size().width < 200 ? "待添加" : "请在组件设置中添加"}</text>
      </view>
    }>
      <For each={rows()}>{row =>
        <view style={{ flexDirection: "row", gap: layout().gap }}>
          <For each={row}>{item => <Tile item={item} />}</For>
        </view>
      }</For>
      <Show when={layout().pages > 1}>
        <view style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between",
          width: "100%", maxWidth: 180, height: layout().footer }}>
          <Arrow step={-1} />
          <text style={{ ...label(), width: size().width < 200 ? 57 : 72 }}>{page() + 1}/{layout().pages}</text>
          <Arrow step={1} />
        </view>
      </Show>
    </Show>
  </view>;
}
mount(() => <Shortcuts />);
