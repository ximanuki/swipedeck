import type { SurfaceId } from "./surfaces";
import type { Variation } from "./variants";
type Material = SurfaceId | "standard";
type RGBSet = [string,string,string,string];

// Paper, reflected light, active surface and key. The symbols use the same
// construction at 38pt in the palette and at 60pt in the theme gallery.
export const standardSwatch: Record<Material,RGBSet> = {
  daily: ["FFFFFF","F0F2F5","D4D8DE","101216"],
  mist: ["252B2B","89938D","515D5B","F4F7F6"],
  bloom: ["F8F2F0","C5E1F5","F6DEE9","085DBA"],
  night: ["141422","347487","AFF2FF","0A1B21"],
  dawn: ["E3EBF2","E9AD83","FAF9FF","181A20"],
  marine: ["344D67","0A1424","91C8FF","428AFF"],
  carbon: ["0F1011","3A3C3E","5D6162","F4F5F6"],
  sky: ["526F89","B7D3EC","31506A","F4F8FD"],
  porcelain: ["F0F1F4","A4D4EA","E5F3FF","0F326D"],
  halo: ["0D0D13","A285ED","84DCEA","F6CCDF"],
  stack: ["E7E6E1","FFFFFF","1D1E20","41BDEF"],
  eight: ["17142C","51407C","9F8ADE","FFDC5F"],
  onair: ["FFF4D5","FFCE42","EF513E","173F9B"],
  terminal: ["0B100F","183A29","50AC78","92F6B9"],
  standard: ["18191E","727982","A4AAB5","FFFFFF"],
};
let serial = 0;
const ns = "http://www.w3.org/2000/svg";
type Attr = Record<string,string|number>;
function shape(parent: SVGElement, tag: string, attrs: Attr) {
  const node = document.createElementNS(ns, tag);
  for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,String(value));
  parent.append(node);
  return node;
}

export function materialSwatch(theme: Material, variant?: Variation | null): SVGSVGElement {
  const [bg,light,select,key] = variant
    ? [variant.bg,variant.light,variant.selection,variant.cta]
    : standardSwatch[theme].map(n => "#" + n) as RGBSet;
  const svg = document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 64 64");
  svg.setAttribute("class","material-icon");
  svg.setAttribute("aria-hidden","true");
  const defs = shape(svg,"defs",{});
  function gradient(colors: string[], x2=0, y2=100, radial=false) {
    const id="ink-" + ++serial;
    const ramp=shape(defs,radial?"radialGradient":"linearGradient",radial?{id}:{id,x1:0,y1:0,x2:x2+"%",y2:y2+"%"});
    colors.forEach((color,i)=>shape(ramp,"stop",{offset:i/(colors.length-1),"stop-color":color}));
    return "url(#" + id + ")";
  }
  const rect = (x:number,y:number,width:number,height:number,fill:string,opacity=1,rx=0) =>
    shape(svg,"rect",{x,y,width,height,fill,opacity,rx});
  const disc=(cx:number,cy:number,r:number,fill:string,opacity=1) => shape(svg,"circle",{cx,cy,r,fill,opacity});
  const path=(d:string,fill:string,opacity=1,attr:Attr={})=>shape(svg,"path",{d,fill,opacity,...attr});
  const ring=(r:number,stroke:string,width:number,attr:Attr={})=>shape(svg,"circle",{cx:32,cy:32,r,fill:"none",stroke,"stroke-width":width,...attr});
  const white="#FFFFFF";
  rect(0,0,64,64,gradient([bg,light],theme==="daily" ? 68:14));
  switch (theme) {
    case "onair": {
      path("M24 12L31 19L43 8","none",1,{stroke:key,"stroke-width":3.5,"stroke-linecap":"round"});
      rect(8,19,48,36,key,1,10);
      rect(8,16,48,36,select,1,10);
      rect(12,20,32,27,key,1,7);
      path("M25 25L36 33L25 41Z",bg);
      disc(50,26,2.2,bg); disc(50,34,2.2,bg);
      break;
    }
    case "daily":
      rect(11,11,42,42,select,.72,15);
      rect(16,16,32,32,key,1,11);
      path("M21 33l7 7 15-16","none",1,{stroke:bg,"stroke-width":4,"stroke-linejoin":"round","stroke-linecap":"round"});
      break;
    case "mist":
      disc(22,26,27,gradient([key,key+"00"],0,100,true),.85);
      rect(0,25,64,39,gradient([select,light]),.7);
      rect(19,0,26,64,gradient([white+"4D",white+"00",white+"3D"],100,0));
      rect(19,0,1,64,white,.53); rect(0,25,64,1,key,.49);
      path("M0 55C21 48 39 65 64 42V65H0Z",key,.15); break;
    case "bloom":
      for (let i=0; i<5; i++) shape(svg,"ellipse",{cx:32,cy:21,rx:10,ry:15,transform:"rotate("+i*72+" 32 32)",fill:gradient([white,select,key]),opacity:.87});
      disc(32,32,4,key);break;
    case "night":
      disc(45,28,19,gradient([select,select+"00"],0,100,true),.28);
      disc(45,27,9,variant?.accent ?? select);disc(48.5,24.8,8.4,bg,.91);
      for(const [x,y] of [[17,19],[27,34],[13,42],[31,11],[49,49],[55,13]] as const)disc(x,y,.95,white,.89);
      path("M0 52 Q21 43 34 48 T64 44V64H0Z",key,.44); break;
    case "marine":
      for(let i=0;i<8;i++) path("M-4 "+(22+i*4)+"Q12 "+(9+i*4)+" 31 "+(22+i*4)+"T68 "+(22+i*4),"none",1-i*.085,{stroke:i===0?key:i<3?white:select,"stroke-width":i===0?3:1.3});
      disc(42,16,3.3,key); break;
    case "dawn":
      disc(32,36,25,gradient([white,light+"00"],0,100,true),.82);
      disc(32,37,13,select);rect(0,38,64,26,gradient([key,light]),.86);
      for(let i=0;i<4;i++)rect(17+i*4,39+i*4,30-i*8,1.6,white,1-i*.18); break;
    case "sky":
      disc(44,20,10,key,.93);
      path("M0 38C2 24 13 21 20 26A14 14 0 0 1 46 35Q59 32 64 43V65H0Z",gradient([white,light]),.85);
      path("M0 49Q14 40 25 50C25 40 38 37 44 44Q57 36 64 44V65H0Z",gradient([light,select]),.61);break;
    case "carbon":
      disc(32,32,27,gradient([light,bg],100,94));disc(32,32,20,bg);
      for(let i=0;i<40;i++)shape(svg,"rect",{x:31.4,y:6.5,height:i%5===0?5:3,width:i%5===0?1.9:1,fill:i===5?key:white,opacity:i%5===0?1:.5,transform:"rotate("+i*9+" 32 32)"});
      disc(32,32,16.4,gradient([select,bg],47,95));path("M36 28L43 21","none",1,{stroke:key,"stroke-width":2.8});break;
    case "porcelain":
      rect(0,0,64,64,gradient([white,light],55,90),.64);
      disc(33,36,21,key,.11);disc(31,31,21,gradient([white,select,light],92,83));
      ring(18.5,gradient([white,light],80,100),2);
      disc(32,32,10,gradient([key,light],95,40));break;
    case "halo":
      rect(0,0,64,64,bg);
      disc(32,32,32,gradient([bg,light,bg],0,0,true),.33);
      ring(20,gradient([key,select,light],85,83),6.5);ring(22,gradient([white,select,key],50,100),1.65);
      ring(16,gradient([light,white,light],97,10),.88);break;
    case "stack":
      rect(12,15,9,34,select);rect(26,8,12,47,key);rect(43,22,9,27,select);break;
    case "eight":
      svg.setAttribute("shape-rendering","crispEdges");
      path("M29 7H35V17H40V23H46V28H55V35H46V40H40V46H35V56H29V46H24V40H18V35H9V28H18V23H24V17H29Z",key);
      rect(29,23,6,18,bg);rect(24,28,16,7,bg);rect(10,11,6,6,select);rect(49,46,6,6,select);break;
    case "terminal":
      for(let i=0;i<16;i++)rect(0,i*4,64,1,key,.058);
      path("M12 21L23 32 12 43","none",1,{stroke:key,"stroke-width":4,"stroke-linejoin":"round"});
      rect(29,40,12,3,key);rect(44,22,8,21,key,.85);rect(10,13,15,1.5,select,.5); break;
    default:
      for(let i=0;i<3;i++)rect(14+i*6,17+i*10,25,5,[select,key,white][i]!,1,1.8);
  }
  return svg;
}
