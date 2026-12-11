import { Show } from "solid-js";
import { tokens } from "./design-tokens";
import { font } from "./typography";

/** Shared family ring; undefined progress draws only the neutral track. */
export function ProgressRing(props: { diameter: number; progress?: number; label: string; accent: string; track: string; text: string }) {
 const circumference = Math.PI * 88;
 return <view style={{ width: props.diameter, height: props.diameter, flexShrink: 0, alignItems: "center", justifyContent: "center" }}>
  <svg width={props.diameter} height={props.diameter} viewBox="0 0 100 100" style={{ position: "absolute", left: 0, top: 0, width: props.diameter, height: props.diameter }}>
   <circle cx={50} cy={50} r={44} fill="none" stroke={props.track} strokeWidth={8} />
   <Show when={props.progress !== undefined}><circle cx={50} cy={50} r={44} fill="none" stroke={props.accent} strokeWidth={8} strokeLinecap="round" strokeDasharray={[circumference,circumference]} strokeDashoffset={circumference * (1-Math.max(0,Math.min(1,props.progress ?? 0)))} transform="rotate(-90 50 50)" style={{ transition: `stroke-dashoffset ${tokens.motion}` }} /></Show>
  </svg>
  <Show when={props.label}><text style={{ ...font(20,1,600), color: props.text, textAlign: "center" }}>{props.label}</text></Show>
 </view>;
}
