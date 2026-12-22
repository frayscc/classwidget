import { For, Show, createMemo } from "solid-js";
import { mount, useResponsive, useSettings, type Style } from "@vitrine/sdk";
import { semanticColors, tokens, type Palette } from "../../shared/design-tokens";
import { cardPadding, contentWidth } from "../../shared/layout";
import { surface } from "../../shared/surfaces";
import { usePalette } from "../../shared/theme";
import { font } from "../../shared/typography";
import { condition, dayName, placeholder, report } from "./model";

function Sky(props: { size: number; code: number; night?: boolean; p: Palette }) {
  const sun = semanticColors.yellow[1], sunlight = semanticColors.orange[1];
  const kind = () => condition(props.code);
  const day = () => props.code <= 2;
  const clear = () => props.code === 0;
  const rain = () => kind().endsWith("雨") && kind() !== "雷雨";
  const cloud = () => props.p.colorful ? props.p.text : semanticColors.blue[1];
  return <view style={{ width: props.size, height: props.size, flexShrink: 0 }}>
    <svg width={props.size} height={props.size} viewBox="0 0 80 80" style={{width: props.size, height: props.size}}>
      <Show when={day() && !props.night}>
        <path transform={clear() ? "" : "translate(23 0) scale(.72)"} d="M40 5 V12 M40 68 V75 M5 40 H12 M68 40 H75 M15 15 L20 20 M60 60 L65 65 M15 65 L20 60 M60 20 L65 15" stroke={sunlight} strokeWidth={5} strokeLinecap="round" fill="none" />
        <circle cx={clear()?40:52} cy={clear()?40:29} r={clear()?22:16} fill={sun} stroke={sunlight} strokeWidth={2}/>
      </Show>
      <Show when={day() && props.night}>
        <path transform={clear() ? "" : "translate(18 -1) scale(.8)"} d="M39 9 C26 37 50 55 70 46 C62 83 5 72 10 36 Q14 12 39 9Z M55 7 Q56 18 66 19 Q56 21 55 31 Q53 21 43 19 Q54 18 55 7Z" fill={sun}/>
      </Show>
      <Show when={!clear()}>
        <path transform={props.code <= 3 ? "translate(0 9)" : ""} d="M21 53 C0 53 0 26 18 24 C23 2 57 2 61 26 C79 26 81 53 60 53 Z" fill={cloud()}/>
        <path transform={props.code <= 3 ? "translate(0 9)" : ""} d="M7 39 Q12 46 24 46 H59 Q68 46 74 39 Q73 53 60 53 H21 Q8 53 7 39Z" fill={props.p.accent} fillOpacity={.23}/>
      </Show>
      <Show when={rain()}><path d="M24 60 L20 69 M42 60 L36 74 M59 60 L55 69" stroke={props.p.accent} strokeWidth={5} strokeLinecap="round" fill="none"/></Show>
      <Show when={kind()==="雷雨"}><path d="M37 36 H53 L42 51 H52 L27 77 L34 58 H25Z" fill={sun} stroke={sunlight} strokeWidth={2}/></Show>
      <Show when={kind()==="雪"}><For each={[21,40,59]}>{x=><circle cx={x} cy={x===40?70:63} r={4} fill={props.p.accent}/>}</For></Show>
      <Show when={kind()==="雾"}><path d="M11 61 H67 M21 71 H59" stroke={props.p.accent} strokeWidth={4} strokeLinecap="round" fill="none"/></Show>
    </svg>
  </view>;
}

function Weather() {
  const settings = useSettings({theme:"auto", _weather: undefined as unknown});
  const p = usePalette(settings,"blue"), r = createMemo(() => report(settings()._weather));
  const size = useResponsive({square:[136,136],wide:[280,136],tall:[136,280]});
  const pad = () => cardPadding(size().height < 160 || size().width < 235);
  const w = () => contentWidth(size().width, pad()), h = () => contentWidth(size().height, pad());
  const compact = () => w() < 178;
  const cramped = () => h() < 87;
  const large = () => w() >= 320 && h() >= 170;
  const skySize = () => compact() ? 34 : large() ? 100 : Math.min(tokens.ringDiameter, h() - 4);
  const tempSize = () => compact() ? 30 : large() ? tokens.type.countdown : cramped()?32:36;
  const text = (px: number, color = p().text, weight = 600): Style =>
    ({...font(px,1,weight), lineHeight:tokens.displayLineHeight, color, textOverflow:"ellipsis", minWidth:0});
  const range = createMemo(() => r()?.days.find(d => d.date === r()?.today));
  const next = createMemo(() => {
    const count = w() < 208 ? 0 : Math.floor((h() - (large()?135:108)) / 37);
    return r()?.days.filter(d=>d.date > r()!.today).slice(0,Math.max(count,0)) ?? [];
  });
  const cached = () => r()?.state === "cached";
  const line = () => {
    const d=range();
    if(cached()) return w() < 238 && r()?.at.includes("昨日") ? "昨日缓存" : "缓存 " + r()?.at;
    if (!d || compact()) return condition(r()!.code);
    return d.low + "°  –  " + d.high + "°";
  };
  return <view style={{ ...surface(p(),size().width,size().height), padding:pad(), flexDirection:"column", justifyContent:"center", gap:tokens.space.small }}>
    <Show when={r()} fallback={<view style={{alignItems:"center",flexDirection:"column",gap:4}}>
      <text style={text(22,p().accent)}>天气</text>
      <text style={text(20)}>{placeholder(settings()._weather)}</text>
      <Show when={w()>=208 && h()>=90 && placeholder(settings()._weather)==="设置城市"}>
        <text style={text(20,p().secondary,500)}>桌面壁纸 › 所在城市</text>
      </Show>
    </view>}>
      {data => <>
        <view style={{width:"100%",flexDirection:"row",alignItems:"center",justifyContent:"space-between"}}>
          <view style={{flexDirection:"column",gap:cramped()?0:3,minWidth:0,flexShrink:1}}>
            <Show when={!cramped() || !compact()}>
              <text style={{...text(large()?26:20),width:"100%"}}>{cramped() && cached() ? "缓存 " + data().at : data().name + (!compact() && w()>=216 ? " · "+condition(data().code):"")}</text>
            </Show>
            <view style={{flexDirection:"row",alignItems:"center",gap:4}}>
              <text style={text(tempSize(),p().accent)}>{data().temperature}°</text>
              <Show when={compact() && w() >= 90 && data().temperature >= 0}>
                <Sky size={skySize()} code={data().code} night={data().night} p={p()}/>
              </Show>
            </view>
            <Show when={!cramped() || compact()}>
              <text style={text(20,p().secondary,500)}>{compact() && cached() ? "缓存" : line()}</text>
            </Show>
          </view>
          <Show when={!compact()}><Sky size={skySize()} code={data().code} night={data().night} p={p()}/></Show>
        </view>
        <Show when={next().length}>
          <view style={{width:"100%",height:1,background:p().track}}/>
          <For each={next()}>{d =>
            <view style={{width:"100%",height:29,alignItems:"center",justifyContent:"space-between",flexDirection:"row"}}>
              <text style={text(20)}>{dayName(d.date,data().today)}</text>
              <Sky size={30} code={d.code} p={p()}/>
              <Show when={w()>=288}><text style={{...text(20,p().secondary,500),width:46}}>{condition(d.code)}</text></Show>
              <text style={{...text(20,p().secondary,500),width:56,textAlign:"right"}}>{d.low}°</text>
              <text style={{...text(20),width:56,textAlign:"right"}}>{d.high}°</text>
            </view>
          }</For>
        </Show>
      </>}
    </Show>
  </view>;
}
mount(()=><Weather/>);
