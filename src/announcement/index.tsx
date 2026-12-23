import { createMemo, For, Show } from "solid-js";
import { mount, useResponsive, useSettings } from "@vitrine/sdk";
import { surface } from "../../shared/surfaces";
import { cardPadding, contentWidth } from "../../shared/layout";
import { tokens } from "../../shared/design-tokens";
import { font } from "../../shared/typography";
import { usePalette } from "../../shared/theme";
import { usePage } from "../../shared/pages";
import { announcementPages, defaults, resolveAnnouncements } from "./model";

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
  const pages = createMemo(() => announcementPages(items(), width(),
    contentWidth(size().height, pad()) - (tiny() ? 0 : Math.ceil(heading() * tokens.lineHeight) + gap()),
    s().showPinnedBadge, s().showExpiry), undefined, {
    equals: (a, b) => JSON.stringify(a) === JSON.stringify(b),
  });
  const page = usePage(pages);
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
        <Show when={page.indicator()}>
          <text style={{ ...font(20, 1, 500), color: p().secondary, textOverflow: "ellipsis", flexShrink: 1, minWidth: 0 }}>{page.indicator()}</text>
        </Show>
      </view>
      </Show>
      <view style={{ width: "100%", flexDirection: "column" }}>
        <For each={page.current()}>{line =>
          <text style={{ ...font(line.size, 1, line.kind === "meta" ? tokens.weight.medium : tokens.weight.semibold), color: line.kind === "meta" ? p().secondary :
            line.kind === "title" && line.highlight ? p().accent : p().text, width: "100%", marginTop: line.before,
            height: Math.ceil(line.size * tokens.lineHeight), flexShrink: 0 }}>{line.text}</text>
        }</For>
      </view>
    </Show>
  </view>;
}
mount(() => <Announcement />);
