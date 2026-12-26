// Keys follow CLARIFY_TABLE and CLARIFY_VISUAL_STYLES. All marks inherit the stroke from icon().
import {
  Blend, CirclePlay, Columns2, EyeOff, FileText, Image, MessagesSquare, MousePointerClick,
  PanelsTopLeft, RotateCw, SearchExclamationPoint, Sparkles, Split,
} from "lucide";

export const clarifyIcons = {
  // Leave the top of the right page open for the question mark.
  clarify_term: [
    ["path", { d: "M12 5v16M12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4a5 5 0 0 1 4 2 5 5 0 0 1 4-2h4a2 2 0 0 0 2-2v-3" }],
    ["path", { d: "M15.5 5a3 2.5 0 0 1 6 0c0 2-3 2-3 4" }],
    ["path", { d: "M18.5 12.5h.01" }],
  ],
  clarify_visual: Image,
  clarify_dense: FileText,
  clarify_access: EyeOff,
  clarify_consequence: Split,
  clarify_verify: SearchExclamationPoint,
  clarify_discuss: MessagesSquare,
  clarify_remix: Blend,
  clarify_reframe: [
    ...RotateCw,
    ["path", { d: "M9 9.5a3 2.5 0 0 1 6 0c0 2-3 2-3 4" }],
    ["path", { d: "M12 17h.01" }],
  ],
  show_auto: Sparkles,
  show_compare: Columns2,
  show_illustration: PanelsTopLeft,
  show_video: CirclePlay,
  show_prototype: MousePointerClick,
} as const;
