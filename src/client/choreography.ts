import type { Direction } from "../shared/types";
import type { SurfaceId } from "./surfaces";
import { reduced } from "./motion";

type Manner = SurfaceId | "standard" | "fade" | "depth";

// Durations are in milliseconds. Keep the mechanical path independent of
// the duration of a reply, the undo period, and the actual hold threshold.
const spring = "cubic-bezier(.19,1.19,.28,1)";
const smooth = "cubic-bezier(.20,.75,.19,1)";
const settle = "cubic-bezier(.23,.95,.3,1)";
const crisp = "cubic-bezier(.18,.8,.28,1)";
// Textholders react immediately. Secondary planes settle more slowly.
const float = "cubic-bezier(.22,.62,.21,1)";
const pace = {
  standard: [280,0,220,8,smooth], daily: [360,17,234,3,settle],
  onair: [613,34,336,7,"cubic-bezier(.18,1.08,.32,1)"],
  night: [846,52,319,3,float], mist: [720,33,290,5,float],
  marine: [635,38,278,6,settle], bloom: [563,32,263,8,spring],
  carbon: [266,14,194,1,crisp], sky: [920,44,342,2,float],
  porcelain: [486,24,254,4,settle], stack: [343,18,219,6,crisp],
  halo: [685,30,282,5,smooth], dawn: [805,38,318,4,float],
  eight: [274,22,209,0,"steps(7,end)"], terminal: [218,15,176,0,"steps(13,end)"],
  fade: [460,0,232,0,smooth], depth: [670,28,285,4,float],
} as const satisfies Record<Manner,readonly [number,number,number,number,string]>;

function tempo():number {
  if (document.body.dataset.userMotion === "quiet") return .48;
  const rate=document.body.dataset.userTempo;
  return rate === "slow" ? 1.4 : rate === "quick" ? .72 : 1;
}

function manner(): Manner {
  const override = document.body.dataset.userMotion;
  if (override === "quiet" || override === "fade") return "fade";
  if (override === "depth") return "depth";
  const design = document.documentElement.dataset.design;
  return design && Object.hasOwn(pace, design) ? design as Manner : "standard";
}

type Node = HTMLElement | SVGElement;
const playing = new WeakMap<Node, Map<string, Animation>>();
function play(node: Node | null, part: string, frames: Keyframe[], duration: number,
              easing = smooth, delay = 0): Animation | null {
  if (!node || reduced() || document.hidden || !node.animate) return null;
  let list = playing.get(node);
  if (!list) { list = new Map(); playing.set(node,list); }
  list.get(part)?.cancel();
  const scale=tempo();
  const track = node.animate(frames,{duration:duration*scale,easing,delay:delay*scale,fill:"backwards"});
  list.set(part,track);
  const done = () => { if (list.get(part) === track) list.delete(part); };
  void track.finished.then(done,done);
  return track;
}
const atRest = {transform:"none",opacity:1};
function arrival(style:Manner, row:number): Keyframe[] {
  const odd = row % 2 ? -1 : 1;
  switch(style) {
    case "onair":return [
      {transform:"translateY(-8px) scale(.978) rotate("+odd*.66+"deg)",opacity:.38},
      {transform:"translateY(-1px) scale(1.003)",opacity:1,offset:.76},atRest];
    case "terminal":return [{clipPath:"inset(0 78% 0 0)"},{clipPath:"inset(0)"}];
    case "eight":return [{transform:"translateY(-8px)", opacity:.56},{transform:"translateY(2px)",offset:.65},atRest];
    case "stack":return [{transform:"translateX(17px)",clipPath:"inset(0 49% 0 0)"},{clipPath:"inset(0)",transform:"translateX(0px)"}];
    case "carbon":return [{transform:"translateX(-6px)",opacity:.6},atRest];
    case "daily":return [{transform:"translateY(6px) scale(.987)",opacity:.75},atRest];
    case "mist":case "depth":return [{transform:"perspective(700px) translateZ(-46px) rotateX(3deg)",filter:"blur(1.25px)",opacity:.74},{transform:"none",opacity:1,filter:"blur(0px)"}];
    case "sky":return [{transform:"translate("+odd*7+"px, 9px)",filter:"blur(1.35px)",opacity:.77},{transform:"none",filter:"none",opacity:1}];
    case "dawn":return [{transform:"translateY(12px)",filter:"brightness(1.12)",opacity:.7},{transform:"none",filter:"brightness(1)",opacity:1}];
    case "bloom":return [{transform:"translateY(12px) scale(.962) rotate("+odd*1.85+"deg)",opacity:.7},atRest];
    case "marine":return [{transform:"translateY(12px)",opacity:.58},{offset:.66,transform:"translateY(-2px)"},atRest];
    case "night":return [{transform:"translateY(7px) scale(.976)",opacity:.75},atRest];
    case "porcelain":return [{transform:"translateY(5px)",filter:"brightness(.94)",opacity:.85},{transform:"none",filter:"none",opacity:1}];
    case "halo":return [{transform:"scale(.957)",filter:"saturate(1.8) brightness(1.27)",opacity:.52},{transform:"none",filter:"none",opacity:1}];
    default:return [{opacity:.68},{opacity:1}];
  }
}

let restore: Direction | "back" | undefined;
export function returningFrom(direction: Direction | null): void { restore = direction ?? "back"; }

/** Never apply secondary transforms to the tracked card. It has one owner,
 * the user's finger. Labels and controls travel on their individual planes. */
export function enterCard(card: HTMLElement): void {
  const side=restore;
  restore=undefined;
  if (reduced() || document.hidden) return;
  const style=manner();
  card.dataset.motion = style;
  const [ms,gap,,,ease] = pace[style];
  if (style === "standard") return;
  const rows=Array.from(card.querySelectorAll<HTMLElement>(".opts > .opt-item"));
  // Target the question heading itself so theme clip-path/scale entrances (Stack, Terminal, Halo)
  // never clip or compress the paired reference links / 原文 / 複数選択 controls below it.
  const heading=card.querySelector<HTMLElement>(".l1-decide, .seq-prompt") ?? card.querySelector<HTMLElement>(".l1");
  const flat=style==="fade";
  // In a dense decision the user may already be reading the last option
  // while the first settles. Keep the type sharp throughout the entrance.
  const reading = !!card.querySelector('.direction-set') &&
    (style === "mist" || style === "sky" || style === "depth");
  const settleText: Keyframe[] = [{ opacity: .86, transform: "translateY(3px)" }, atRest];
  if (style==="onair") {
    // Paper hinges. The presenter arrives after the name, with a reverse
    // beat for undo. Neither path takes ownership of the gesture surface.
    const face = card.querySelector<HTMLElement>(".bot-av-card");
    const art = card.querySelector<HTMLElement>(".tv-placards,.tv-set > .tv-art");
    play(face,"speaker",side ? [
      {transform:"rotate(20deg) scale(.77)",opacity:.45},
      {transform:"rotate(-7deg) scale(1.06)",offset:.61},atRest
    ] : [{transform:"translateX(-7px) rotate(-9deg)",opacity:.4},atRest],565,spring);
    play(art,"speaker",side ? [
      {transform:"translateY(-3px) rotate(4deg) scale(.95)",opacity:.47},
      {transform:"translateY(2px) rotate(-1.3deg)",opacity:1,offset:.55},atRest
    ] : [
      {transform:"translateY(11px) rotate(-2.15deg) scale(.94)",opacity:.18},
      {transform:"translateY(-2px) rotate(.65deg) scale(1.003)",opacity:1,offset:.61},atRest
    ],side?598:756,settle,side?24:56);
  }
  if (side && !flat) {
    const x=side==="left"?-53:side==="right"?53:0;
    const y=side==="up"?-32:side==="down"?32:0;
    play(card.querySelector(".card-scroll"),"undo",[
      {transform:"translate3d("+x+"px,"+y+"px,0) scale(.964)",opacity:.56},
      {transform:"translate("+(-x*.055)+"px,"+(-y*.06)+"px) scale(1.002)",offset:.77},atRest
    ],Math.max(216,ms),ease);
  } else {
    play(heading,"enter",reading ? settleText : arrival(style,0),ms,ease);
  }
  for(const [i,el] of rows.slice(0,8).entries()){
    // A restored selection meets the finger before its neighbours.
    const rank=side ? Math.min(Math.abs(i-rows.findIndex(row=>row.querySelector(".is-selected,.is-checked"))),4) : Math.min(i,4);
    play(el, "enter", side ? [{opacity:.55},{opacity:1}] : reading ? settleText : arrival(style,i),
      ms, ease, (reading ? Math.min(25,gap) : gap) * (rank+1));
  }
  play(card.querySelector(".cc-left"),"enter",flat ? [{opacity:.62},{opacity:1}]:[{transform:"translateY(4px)",opacity:.68},atRest],ms,ease,Math.min(50,gap*2));
}

/** A short effect is owned by its element. No clones, duplicate IDs or
 * listeners escape a card, even if the next action interrupts it. */
function accent(host: HTMLElement, name:string,frames:Keyframe[],ms:number,ease=smooth,delay=0) {
  for (const old of host.querySelectorAll(":scope > .echo-"+name)) old.remove();
  const layer=document.createElement("i");
  layer.className="motion-echo echo-"+name;
  layer.setAttribute("aria-hidden","true");
  host.appendChild(layer);
  const active=play(layer,"echo",frames,ms,ease,delay);
  if(!active) layer.remove();
  else void active.finished.then(()=>layer.remove(),()=>layer.remove());
}
const flash:Keyframe[]=[{transform:"translateX(-115%)",opacity:0},{opacity:.9,offset:.35},{transform:"translateX(115%)",opacity:0}];
const pulse:Keyframe[]=[{opacity:.77,transform:"scale(.09)"},{opacity:0,transform:"scale(1.2)"}];

export function touchOrigin(button:HTMLElement,x:number,y:number):void {
  const box=button.getBoundingClientRect();
  button.style.setProperty("--touch-x",Math.max(0,Math.min(100,(x-box.left)*100/box.width))+"%");
  button.style.setProperty("--touch-y",Math.max(0,Math.min(100,(y-box.top)*100/box.height))+"%");
}

/** Bridge the old and new choice rectangles across a same-card DOM refresh. */
export function selectMotion(button: HTMLElement, previous?:DOMRect, origin?:[string,string]): void {
  if(reduced() || !button.isConnected || !button.animate) return;
  const style=manner();
  if (origin) {
    button.style.setProperty("--touch-x",origin[0]||"50%");
    button.style.setProperty("--touch-y",origin[1]||"50%");
  }
  const symbol=button.querySelector<HTMLElement>(".opt-ar");
  const label=button.querySelector<HTMLElement>(".opt-label");
  const mark=button.querySelector<SVGElement>(".opt-radio svg,.opt-check svg");
  const current=button.getBoundingClientRect();
  const dx=previous ? previous.left-current.left:0;
  const dy=previous ? previous.top-current.top:0;
  if(style==="fade") { play(button,"select",[{opacity:.72},{opacity:1}],128);return; }
  if(style==="daily" || style==="stack" || style==="carbon") {
    if (previous && Math.hypot(dx,dy)>2 && Math.abs(dy)<innerHeight*.7) {
      accent(button,"track",[
        {transform:"translate("+dx+"px,"+dy+"px) scale(.97)",opacity:.39},
        {transform:"translate(0,0) scale(1)",opacity:0}
      ],style==="carbon"?145:225,crisp);
    }
    play(label,"label",[{transform:"translateX(-4px)"},{transform:"translateX(1.4px)",offset:.6},atRest],185);
    if(style==="stack") play(button.querySelector(".opt-num"),"number",[{transform:"translateY(6px)"},atRest],185,spring);
  }
  if(style==="onair") {
    const tilt = button.closest(".opt-item")?.previousElementSibling ? 1 : -1;
    const stage = button.closest(".card")?.querySelector<HTMLElement>(".tv-placards,.tv-set > .tv-art");
    play(stage ?? null,"choose",[
      atRest,{transform:"translateY(-2px) rotate("+(-tilt*2.3)+"deg)",offset:.31},
      {transform:"translateY(1px) rotate("+(tilt*.42)+"deg)",offset:.71},atRest
    ],630,smooth);
    play(button,"paper-key",[{transform:"translateY(0)"},{transform:"translateY(2px) scale(.985)",offset:.37},atRest],400,settle);
    play(label,"paper-type",[{transform:"rotate(-2deg)"},{transform:"rotate(.6deg)",offset:.56},atRest],425,smooth);
  }
  if(style==="mist"||style==="depth"||style==="halo"){
    play(button,"lens",[{transform:"perspective(850px) translateZ(-19px) rotateX(1.8deg)"},{transform:"perspective(850px) translateZ(6px)",offset:.55},atRest],480,settle);
    accent(button,"shimmer",flash,style==="halo"?880:690);
  }
  if(style==="marine"||style==="night"){
    accent(button,"wave",pulse,705);
    if(style==="marine")accent(button,"wave2",pulse,755,float,128);
    if(style==="night")play(label,"focus",[{opacity:.5,letterSpacing:".075em"},{opacity:1}],586);
  }
  if(style==="dawn"||style==="sky"){
    accent(button,"shine",flash,790);
    play(symbol,"rise",[{transform:"translateY(5px)",opacity:.48},atRest],295,spring);
  }
  if(style==="bloom"){
    play(symbol,"bloom",[{transform:"rotate(-17deg) scale(.73)"},{transform:"rotate(6deg) scale(1.09)",offset:.56},atRest],520);
    play(button,"lift",[{transform:"translateY(3px)"},atRest],255,spring);
  }
  if(style==="porcelain"){
    play(symbol,"button",[{transform:"scale(.94) translateY(2px)",filter:"brightness(.9)"},{transform:"scale(1.045)",filter:"brightness(1.035)",offset:.55},{transform:"none",filter:"none"}],255);
    accent(button,"shine",flash,540);
  }
  if(style==="eight"){
    play(button,"pixel",[{transform:"translateY(3px)"},{transform:"translateY(-2px)",offset:.62},atRest],140,"steps(3,end)");
    accent(button,"pixel",flash,170,"steps(9,end)");
  }
  if(style==="terminal")accent(button,"scan",flash,124,"steps(14,end)");
  if(mark)play(mark,"check",[{transform:"scale(.45)",opacity:.55},{transform:"scale(1.18)",offset:.58},atRest],style==="terminal"?97:215,style==="eight"?"steps(4,end)":settle);
}

/** Start at the projected release velocity. Cubic-bezier slope at t=0
 * equals y1 / x1; convert pixels/ms into normalized distance/time. */
export function flightTiming(baseMs:number, speed:number, distance:number) {
  const v=Math.min(4,Math.max(0,Number.isFinite(speed)?speed:0));
  const duration=Math.round(Math.max(124,baseMs/(1+v*.155)));
  const slope = Math.min(3.2,v*duration/Math.max(1,distance));
  const x=.23;
  return {duration, ease:"cubic-bezier(" + x + "," + (slope*x).toFixed(4) + ",.48,.96)"};
}

export function springBack(wall:boolean):string {
  if(reduced())return "none";
  const style=manner();
  if (style==="fade")return "transform 135ms ease-out";
  if (style==="terminal"||style==="eight")return "transform 158ms steps(7,end)";
  if (style==="carbon"||style==="stack")return "transform 189ms cubic-bezier(.16,.92,.2,1.025)";
  if (style==="bloom"||style==="marine")return "transform 354ms cubic-bezier(.23,1.32,.31,1)";
  if (style==="onair")return "transform 392ms cubic-bezier(.20,1.26,.26,1)";
  if (style==="mist"||style==="night"||style==="sky")return "transform 513ms cubic-bezier(.2,1.09,.26,1)";
  return wall ? "transform 285ms cubic-bezier(.21,1.23,.34,1)" : "transform 263ms cubic-bezier(.15,1.07,.3,1)";
}

export function flyProfile(speed:number,distance:number) {
  const style=manner();
  const [, ,duration,rotation]=pace[style];
  const ease = style==="eight" ? "steps(10,end)" : style==="terminal" ? "cubic-bezier(.29,.06,.15,1)" :
    style==="stack" || style==="carbon" ? "cubic-bezier(.34,.04,.53,.86)" : "cubic-bezier(.28,.25,.56,.93)";
  const scale = style==="mist" || style==="depth" || style==="halo" ? .925 : style==="bloom" ? .964 : 1;
  const custom = style === "terminal" || style === "eight" || style === "fade";
  const travel = Math.round(duration * Math.max(.68,Math.min(1.14,tempo())));
  return {rotation,scale, ...(custom ? { duration:travel,ease } : flightTiming(travel,speed,distance))};
}

export function commitMotion(card:HTMLElement):void {
  if (reduced() || manner()==="fade") return;
  const bar=card.querySelector<HTMLElement>(".card-confirm-bar");
  if (!bar) return;
  const style=manner();
  const stepped = style==="terminal" || style==="eight";
  play(bar,"close",[{transform:"scale(.972)"},{transform:"scale(1.016)",offset:.53},atRest],stepped?120:194,stepped?"steps(4,end)":settle);
  if (style==="halo" || style==="mist" || style==="sky" || style==="dawn") accent(bar,"shimmer",flash,202);
  else if (stepped) accent(bar,"scan",flash,130,"steps(12,end)");
  else accent(bar,"seal",pulse,246);
}

/** The in-flight answer, not the next question, owns this short broadcast cue. */
export function playTicket(avatar: HTMLElement): void {
  if (reduced() || manner() !== "onair") return;
  play(avatar,"ticket",[
    {transform:"translateX(-5px) scale(.68) rotate(-12deg)",opacity:.55},
    {transform:"translateY(-2px) scale(1.09) rotate(7deg)",opacity:1,offset:.46},
    {transform:"rotate(-3deg)",offset:.73},atRest
  ],676,smooth);
  play(document.querySelector("#sampleTag .air-sign"),"lamp",[
    {opacity:.64,transform:"scale(.96)"},{opacity:1,transform:"scale(1.045)",offset:.48},atRest
  ],560,settle);
}

/** Continue a finger's release, using the current theme and tempo. */
export function releaseSheet(sheet: HTMLElement, distance: number, exiting: boolean): Animation | null {
  const style = manner();
  const [ms,,,,ease] = pace[style];
  if (reduced() || distance < 1) return null;
  const duration = exiting ? Math.min(366, Math.max(180, ms * .42)) : Math.min(495, Math.max(224, ms * .65));
  const offset = style === "fade" ? distance + 20 : Math.max(distance + 30, innerHeight - sheet.getBoundingClientRect().top);
  const frames = exiting
    ? [{ translate: "0 " + distance + "px" }, { translate: "0 " + offset + "px", opacity: .04 }]
    : [{ translate: "0 " + distance + "px" }, { translate: "0 0" }];
  return play(sheet, "release", frames, duration, exiting && !["terminal", "eight"].includes(style)
    ? "cubic-bezier(.34,.21,.41,1)" : ease);
}

export function playSheet(node: HTMLElement):void {
  if (reduced() || !node.animate || !document.documentElement.dataset.design) return;
  const style=manner();
  const [ms,,,,ease]=pace[style];
  const title=node.querySelector<HTMLElement>("h2, .st-title-wrap");
  const body=node.querySelector<HTMLElement>(".st-body,.te-controls,.orig-body,.nav-items,.cv-body,.hold-list,.hist-list,.guide-body");
  if (style==="fade") return;
  if(title)play(title,"heading",arrival(style,0),Math.min(ms,510),ease,22);
  if(body)play(body,"sheet-content",[{opacity:.7},{opacity:1}],Math.min(ms,395),ease);
  if(node.id==="designMenu")node.querySelectorAll<HTMLElement>(".design-swatch").forEach((s,i)=>{
    play(s,"menu",[{transform:"translateY(7px) scale(.91)",opacity:.67},atRest],Math.min(ms,446),ease,Math.min(6,i)*11);
  });
}

let previousDone=0;
export function showProgress(done:number, remaining:number, caption:string):void {
  const style=manner();
  const back=done<previousDone;
  const changed=done!==previousDone;
  previousDone=done;
  const total=done+remaining;
  const meter=document.getElementById("railProgress");
  if(!meter)return;
  meter.hidden=total<2;
  if(meter.hidden)return;
  meter.title=caption;
  meter.setAttribute("aria-valuemax",String(total));
  meter.setAttribute("aria-valuenow",String(done));
  meter.setAttribute("aria-valuetext",caption);
  const stops=Math.min(total,12);
  const lit=Math.floor(done*stops/total);
  const arc=meter.querySelector<SVGCircleElement>(".queue-arc")!;
  const band=meter.querySelector<SVGCircleElement>(".queue-base")!;
  const stride=100/stops;
  const bits=style==="eight" || style==="terminal";
  const ticks=(stride*(bits ? .61 : .73))+" "+(stride*(bits ? .39 : .27));
  for(const c of [arc,band])c.setAttribute("stroke-dasharray",ticks);
  meter.style.setProperty("--arc",(done/total*360)+"deg");
  meter.dataset.lit=String(lit);
  if(!changed||reduced()||meter.offsetWidth===0)return;
  const num = document.getElementById("navCount");
  const sign=back?1:-1;
  const time=bits?158:245;
  play(num,"count",[{transform:"translateY("+(-sign*5)+"px)",opacity:.57},atRest],time,bits?"steps(3,end)":settle);
  if(style!=="fade")play(meter,"advance",[
    {transform:"rotate("+sign*stride*3.6+"deg) scale(.87)"},
    {transform:"rotate(0deg) scale(1.16)",offset:.68},atRest
  ],time+45,bits?"steps(6,end)":settle);
}

/** Reveal the parent layer as the child sheet dismisses. The surface can
 * receive input immediately, including a second tap during the transition. */
export function revealParent():void {
  if (reduced() || document.hidden || document.querySelector("dialog[open]")) return;
  const parent = document.querySelector<HTMLElement>(".sheet-backdrop:not([hidden]) > section");
  // Animate the parent sheet section rather than its scrollable .st-body child:
  // promoting .st-body to a WAAPI layer in the same frame as top-layer dialog
  // dismissal can leave Blink with stale inherited pointer-events / inert state.
  const region = parent ??
    document.querySelector<HTMLElement>("#card:not([hidden]):not([data-exiting]) .card-scroll");
  if (!region || !region.isConnected) return;
  const style=manner();
  const optical=style==="depth"||style==="mist"||style==="sky"||style==="halo";
  const frames: Keyframe[] = optical ?
    [{filter:"blur(1.7px)",opacity:.77,transform:"scale(.983)"},{filter:"blur(0)",opacity:1,transform:"none"}]:
    [{opacity:.75},{opacity:1}];
  play(region,"return",frames,style==="fade"?105:Math.min(526,pace[style][0]),pace[style][4]);
}

export function switchStudioPanel(panel:HTMLElement, oldHeight:number, sign:number): void {
  if (!oldHeight || reduced() || !sign) return;
  const type=manner();
  const height=panel.offsetHeight;
  const ease=pace[type][4];
  const time=Math.min(414,pace[type][0]);
  if (Math.abs(oldHeight-height)>4) {
    play(panel,"size",[{height:oldHeight+"px"},{height:height+"px"}],time,settle);
  }
  const next=panel.querySelector<HTMLElement>(".te-group[role=tabpanel]:not([hidden])");
  play(next,"tab",[{transform:"translateX("+sign*(type==="fade"?0:9)+"px)",opacity:.65},atRest],time,ease);
}

export function studioSample(target:HTMLElement):void {
  if (reduced())return;
  const style=manner();
  const [ms,,,,ease]=pace[style];
  const sample=target.querySelector<HTMLElement>(".sample-key");
  play(sample,"preview",arrival(style,0),ms,ease);
  if(sample) {
    sample.style.setProperty("--touch-x","25%");
    if(style==="marine"||style==="night")accent(sample,"wave",pulse,745);
    else if(style==="mist"||style==="halo"||style==="sky"||style==="dawn")accent(sample,"shimmer",flash,ms+150);
  }
}
