import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { mount, useResponsive, useSettings } from "@vitrine/sdk";
import { tokens } from "../../shared/design-tokens";
import { surface } from "../../shared/surfaces";
import { usePalette } from "../../shared/theme";
import { font } from "../../shared/typography";

type Frame = { image?: string; lights?: [number,number][]; effect?: string; message?: string };
const flakes = Array.from({length: 26}, (_,i) => i);
function Miniature() {
  const settings = useSettings({theme:"auto", material:"transparent", animate:true, _scene:{} as Frame});
  const p = usePalette(settings, "indigo");
  const size = useResponsive({square:[280,280],wide:[424,280],tall:[280,424]});
  const side = () => Math.min(size().height, size().width) - tokens.surfaceInset * 2 - 2;
  const frame = createMemo(() => settings()._scene ?? {});
  const image = createMemo(() => frame().image);
  const [time, setTime] = createSignal(0);
  createEffect(() => {
    if (!settings().animate || !image() || frame().effect === "none") return;
    const timer = setInterval(() => setTime(Date.now() / 1000), 100);
    onCleanup(() => clearInterval(timer));
  });
  const snow = () => frame().effect === "snow";
  return <view style={{...surface(p(),size().width,size().height),alignItems:"center",justifyContent:"center",overflow:"hidden"}}>
    <Show when={image()} fallback={<text style={{...font(20,1,600),color:p().text,textAlign:"center"}}>{frame().message ?? "正在布置场景"}</text>}>
      <view style={{width:side(),height:side()}}>
        <image src={image()!} objectFit="contain" style={{width:side(),height:side()}}/>
        <svg width={side()} height={side()} viewBox="0 0 1000 1000"
          style={{position:"absolute",left:0,top:0,width:side(),height:side()}}>
          <For each={frame().lights}>{(point,i) => {
            const pulse = () => 0.5 + 0.5*Math.sin(time()*2+i()*4.1);
            return <g>
              <circle cx={point[0]*1000} cy={point[1]*1000} r={14+pulse()*9} fill="#ffcb5335"/>
              <circle cx={point[0]*1000} cy={point[1]*1000} r={3+pulse()*4} fill="#fff8d9"/>
            </g>;
          }}</For>
          <Show when={snow() || frame().effect === "sparkle"}>
            <For each={flakes}>{i => <circle
              cx={60+(i*347)%874+Math.sin(time()*0.63+i)*23}
              cy={snow() ? (i*211+time()*(26+i%5*6))%1000 : 50+i*211%886}
              r={snow() ? 3+i%4 : 4+3*Math.sin(time()*2+i)}
              fill={snow() ? "#ffffffce" : "#ffe49dea"}/>}</For>
          </Show>
        </svg>
      </view>
    </Show>
  </view>;
}
mount(Miniature);
