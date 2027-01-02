// Lucide geometry is bundled locally. Only named imports reach the PWA.
// No inner markup is interpolated and agent text cannot select an icon.
import {
  MessageCircle, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, Disc3, PartyPopper, Spline, Images, Split, TvMinimalPlay, Coffee, CloudOff, Clock3, Timer, CirclePause, Radio, CircleAlert, ListFilter, Keyboard, Hand, MousePointerClick, Palette, Paintbrush, Type, AlignLeft, Activity, AudioLines, Languages, Bell, BellOff, Eye, Unplug, Inbox, Volume2, BookOpen, Box, CloudUpload, Layers2, FlaskConical, Zap, Circle, Hexagon, Diamond, Square, Check, ChevronDown, ChevronRight, CircleHelp, FileText, History, Layers,
  Gamepad2, Orbit, MoonStar, CloudFog, Sunrise, Waves, CircleDot, CloudSun, Book, Flower2, DiamondPlus, PanelsTopLeft,
  List, LockKeyhole, Search, Undo2, X, Plus, RefreshCw, PenTool, Terminal, Cloud, NotebookPen, Layers3,
  Compass, Mic, Reply, Scale, Copy, TextCursor, Link, Home, Archive, Pin, PinOff, Trash2, Download,
} from "lucide";
import { clarifyIcons } from "./clarify-icons";

const tea = [
  ["path", { d: "M3 11h15v2a7 7 0 0 1-7 7h-1a7 7 0 0 1-7-7zM18 12h1a2.5 2.5 0 0 1 0 5h-2.25M5 21h12" }],
  ["path", { d: "M9 8c0-3 2.5-5 7-5-.5 4.5-3 6-7 5Z" }],
] as const;
// A small optical size for the Source control. Open counters and three short
// lines keep this recognizable at 13px next to the checkbox and external link.
const sourceSheet = [
  ["rect", {x:"4",y:"2.5",width:"16",height:"19",rx:"3.5"}],
  ["path", {d:"M8 8h8M8 12h8M8 16h4"}],
] as const;
// Glyphs of the buttons that show no words (`.icon-only`), drawn here from scratch. Each one stays 4 to 5 units
// inside the 24 grid and turns on 2 to 2.5 unit corners; CSS makes the line thicker as the glyph gets smaller.
const own = {
  ownClose: [["path", { d: "M5.5 5.5l13 13M18.5 5.5l-13 13" }]],
  ownExpand: [["path", { d: "M14 4.5h5.5V10M19.5 4.5l-6 6M10 19.5H4.5V14M4.5 19.5l6-6" }]],
  ownSave: [["path", { d: "M12 4v11M7.5 10.5L12 15l4.5-4.5" }], ["path", { d: "M4.5 15.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" }]],
  ownBack: [["path", { d: "M19.5 12H4.8M10.8 6l-6 6 6 6" }]],
  ownCopy: [["rect", { x: "9", y: "9", width: "10.5", height: "10.5", rx: "2.5" }], ["path", { d: "M5.6 15A2.2 2.2 0 0 1 4.5 13V6.7a2.2 2.2 0 0 1 2.2-2.2H13A2.2 2.2 0 0 1 15 5.6" }]],
  ownCheck: [["path", { d: "M5 12.5l4.6 4.6L19 7.4" }]],
  ownRotate: [["rect", { x: "3.5", y: "3.5", width: "7.5", height: "12.5", rx: "2" }], ["path", { d: "M14 13h4.5a2 2 0 0 1 2 2v3.5a2 2 0 0 1-2 2H9a2 2 0 0 1-1.7-1" }], ["path", { d: "M14 4.5a4.5 4.5 0 0 1 4.3 4.7M16 7.3l2.3 2.2 2.2-2.3" }]],
} as const;
export const icons = {
  ...own,
  sourceSheet,
  message: MessageCircle,
  swipeRight: ArrowRight, swipeLeft: ArrowLeft, swipeUp: ArrowUp, swipeDown: ArrowDown,
  disconnect: CloudOff, clock: Clock3, timer: Timer, pause: CirclePause, signal: Radio, warn: CircleAlert, filter: ListFilter,
  tea, coffee: Coffee, keyboard: Keyboard, hand: Hand, choose: MousePointerClick,
  paint: Paintbrush, tint: Palette, type: Type, density: AlignLeft, motion: Activity, waveform: AudioLines, language: Languages, bell: Bell, bellOff: BellOff, eye: Eye, connect: Unplug, inbox: Inbox,
  record: Disc3, party: PartyPopper, spring: Spline, images: Images, split: Split, onair: TvMinimalPlay, eight: Gamepad2, terminal: Terminal, halo: Orbit, night: MoonStar, mist: CloudFog, dawn: Sunrise, marine: Waves, carbon: CircleDot, sky: CloudSun,
  daily: Book, bloom: Flower2, porcelain: DiamondPlus, stack: Layers, standard: PanelsTopLeft,
  release: CloudUpload, batch: Layers2, test: FlaskConical, auto: Zap, circle: Circle, square: Square, diamond: Diamond, hexagon: Hexagon,
  sound: Volume2, refresh: RefreshCw, list: List, search: Search, close: X, plus: Plus, lock: LockKeyhole, page: FileText,
  history: History, help: CircleHelp, book: BookOpen, back: Undo2, done: Layers,
  down: ChevronDown, chevronRight: ChevronRight, check: Check, box: Box, pen: PenTool, code: Terminal, cloud: Cloud, notes: NotebookPen, layers: Layers3,
  mic: Mic,
  ...clarifyIcons,
  reply: Reply, copy: Copy, textSelect: TextCursor, link: Link, home: Home, archive: Archive, pin: Pin, pinOff: PinOff, trash: Trash2, download: Download,
} as const;

export function icon(name: keyof typeof icons): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "line-icon");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("stroke-width", "1.7");
  for (const [tag, attrs] of icons[name]) {
    const part = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) if (key !== "key") part.setAttribute(key, String(value));
    svg.appendChild(part);
  }
  return svg;
}

/** A small set of local glyphs for anonymous sources. Actual agent marks,
 * uploads and configured avatars always take precedence over these. */
export function sourceIcon(name: string): SVGSVGElement {
  const kind = /design|art|illustr/i.test(name) ? "pen" : /ops|cloud|infra/i.test(name) ? "cloud"
    : /build|dev|code/i.test(name) ? "code" : /edit|writ/i.test(name) ? "notes"
    : /release|ship/i.test(name) ? "box" : "layers";
  return icon(kind);
}

/** Draw the actual gesture assigned to this choice. The title keeps the
 * conventional arrow available to text-based clients and high contrast tools. */
const directionKeys = { right: "swipeRight", left: "swipeLeft", up: "swipeUp", down: "swipeDown" } as const;
export function directionIcon(dir: keyof typeof directionKeys, arrow: string): SVGSVGElement {
  const svg = icon(directionKeys[dir]);
  const title = document.createElementNS("http://www.w3.org/2000/svg", "title");
  title.textContent = arrow;
  svg.prepend(title);
  return svg;
}

export function mountIcons(): void {
  for (const s of document.querySelectorAll<HTMLElement>("[data-icon]")) {
    const key = s.dataset.icon as keyof typeof icons;
    if (Object.hasOwn(icons, key)) s.replaceWith(icon(key));
  }
}
