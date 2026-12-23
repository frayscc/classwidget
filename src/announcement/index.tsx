import { createMemo, createSignal, onCleanup, For, Show } from "solid-js";
import { mount, useResponsive, useSettings } from "@vitrine/sdk";
import { surface } from "../../shared/surfaces";
import { cardPadding, contentWidth } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { usePage } from "../../shared/pages";
import { announcementPages, noticeTracks, type NoticeLine, defaults, resolveAnnouncements } from "./model";

function Announcement() {
  const s = useSettings(defaults);
  const p = usePalette(s, "purple");
  const size = useResponsive({ square: [136, 136], wide: [280, 136], tall: [136, 208] });
  const pad = () => cardPadding(size().width < 210 || size().height < 220);
  const width = () => contentWidth(size().width, pad());
  const tall = () => size().height >= 260 && width() >= 185;
  const tiny = () => width() < 120 && size().height < 180;
  const heading = () => tall() ? tokens.type.compactTitle : width() >= 165 ? tokens.type.body : tokens.type.label;
  const gap = () => tall() ? tokens.space.small : tokens.space.tight;
  const items = createMemo(() => resolveAnnouncements(s(), Boolean(s().pinnedOnly)), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const height = () => contentWidth(size().height, pad()) - (tiny() ? 0 : Math.ceil(heading() * tokens.lineHeight) + gap());
  const pages = createMemo(() => announcementPages(items(), width(),
    height(),
    s().showPinnedBadge, s().showExpiry), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const scroll = createMemo(() => {
    const tracks = items().length > 1 ? noticeTracks(pages(), height()) : [];
    return tracks.length ? [tracks] : [];
  });
  const page = usePage(() => scroll().length ? [] : pages());
  const indicator = () => scroll().length ? items().length + "条" : page.indicator();
  const renderLine = (line: NoticeLine) => <text style={{ ...font(line.size, 1, line.kind === "meta" ? tokens.weight.medium : tokens.weight.semibold), color: line.kind === "meta" ? p().secondary :
            line.kind === "title" && line.highlight ? p().accent : p().text, width: "100%", marginTop: line.before,
            height: Math.ceil(line.size * tokens.lineHeight), flexShrink: 0 }}>{line.text}</text>;
  const header = () => width() < 165 ? "公告" : s().pinnedOnly ? "置顶公告" : "班级公告";
  const emptyTitle = () => s().pinnedOnly ? "暂无置顶公告" : "暂无公告";
  const emptySize = () => Math.max(tokens.type.caption, Math.min(tall() ? tokens.type.date : tokens.type.status,
    Math.floor((width() - tokens.space.tight) / emptyTitle().length)));
  return <view style={{ ...surface(p(), size().width, size().height), padding: pad(), gap: gap(),
    flexDirection: "column", justifyContent: items().length ? "flex-start" : "center" }}>
    <Show when={items().length} fallback={
      <text style={{ ...font(emptySize(), 1, tokens.weight.semibold), color: p().secondary,
        width: "100%", textAlign: "center", whiteSpace: "normal" }}>
        {emptyTitle()}
      </text>
    }>
      <Show when={!tiny()}>
      <view style={{ width: "100%", flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <text style={{ ...font(heading(), 1, 600), color: p().accent }}>{header()}</text>
        <Show when={indicator()}>
          <text style={{ ...font(20, 1, 500), color: p().secondary, textOverflow: "ellipsis", flexShrink: 1, minWidth: 0 }}>{indicator()}</text>
        </Show>
      </view>
      </Show>
      <view style={{ width: "100%", height: height(), flexShrink: 0, overflow: "hidden", flexDirection: "column" }}>
        <For each={page.current()}>{renderLine}</For>
        <For each={scroll()}>{tracks => {
          const [index, setIndex] = createSignal(0, { equals: false });
          return <For each={[{ ...tracks[index()] }]}>{track => {
            const [moving, setMoving] = createSignal(false);
            const duration = Math.round(track.distance * 1000 / 12);
            let timer = setTimeout(() => {
              setMoving(true);
              const last = index() === tracks.length - 1;
              timer = setTimeout(() => setIndex(last ? 0 : index() + 1), duration + (last ? 2200 : 0));
            }, index() ? 32 : 2200);
            onCleanup(() => clearTimeout(timer));
            return <view style={{ width: "100%", height: track.height, flexShrink: 0, flexDirection: "column",
              transform: `translate(0px, ${-track.offset - (moving() ? track.distance : 0)}px)`,
              transition: `transform ${duration}ms linear` }}>
              <For each={track.lines}>{renderLine}</For>
            </view>;
          }}</For>;
        }}</For>
      </view>
    </Show>
  </view>;
}
mount(() => <Announcement />);
