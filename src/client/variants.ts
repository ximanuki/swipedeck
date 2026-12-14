import type { SurfaceId } from "./surfaces";

export interface Variation {
  name: string;
  bg: string;
  light: string;
  selection: string;
  cta: string;
  ink: string;
  paper: string;
  accent: string;
}
// Backdrop, reflected light, chosen row, commit key, lettering, sheet, active detail.
const v = (name: string, bg: string, light: string, selection: string, cta: string,
    ink: string, paper: string, accent: string): Variation =>
  ({ name, bg: "#" + bg, light: "#" + light, selection: "#" + selection, cta: "#" + cta,
    ink: "#" + ink, paper: "#" + paper, accent: "#" + accent });

export const variations: Record<SurfaceId | "standard", Variation[]> = {
  night: [
    v("Plum","191423","624469","533C60","EDDDEF","FFF3FC","291F31","F1B6E7"),
    v("North","081825","2B536F","30536B","CCEDFF","EAF8FF","132438","8CDFFF"),
    v("Pine","0C1816","335A46","254938","CDE9D5","F4FFF5","142822","A4ECC0"),
    v("Ember","190F14","774639","5A332E","FFE0BE","FFF6ED","321C1A","FFBF8E"),
  ],
  mist: [
    v("Moss","182321","4B6054","3E5548","EDF3E9","F5FAF0","2B3730","CEE2B0"),
    v("Graphite","17191C","484E59","3D444E","E8E9EC","F5F6F8","25272A","D3D7E1"),
    v("Clay","211917","70554D","5E453C","F2E5D7","FFF6EA","392A24","EEBDA6"),
    v("Iris","191A2D","49496D","494963","DEDAFF","F8F5FF","252539","CAC3FF"),
  ],
  dawn: [
    v("Peach","EEE9E2","F3BD9C","FFF8F2","443024","281811","FCF6F1","7D3C26"),
    v("Glacier","EBEFF3","9DCCE3","F8FFFF","153B50","112431","F2F8FE","165277"),
    v("Lilac","F0E9F8","C5B4EF","FEFBFF","432F60","231D36","F9F7FF","624695"),
  ],
  marine: [
    v("Reef","245359","092D34","176E77","59E2D5","F2FFFD","13383A","76F3EA"),
    v("Regatta","2C476B","0E1E34","AF3A2E","FF674E","F0F6FF","142643","FFAB8F"),
    v("Deep","202A40","0A101D","313E5C","D1DBFF","F6F8FF","192136","B6C9FC"),
  ],
  carbon: [
    v("Ash","222225","101011","3E3F45","E7E8EB","F2F2F1","222321","DBD9D4"),
    v("Cobalt","111219","11131B","263B6D","98BBFF","F2F6FF","151B26","7EA7FF"),
    v("Lime","111310","10120E","363E2B","C4F777","F6FAEB","1B1D16","C4F777"),
  ],
  sky: [
    v("Sunrise","85493F","432442","743E48","FFE5CA","FFFAF7","533036","FFCFB4"),
    v("Rain","3F566C","192A36","2B4861","D3EAF3","F3FAFF","243D51","AEDCFF"),
    v("Nightfall","273454","0E142D","344568","E6E4FF","F8F7FF","1E2039","D9CAFF"),
  ],
  onair: [
    v("Encore", "FFFAE9","FFD855","FFE069","203883","17244C","FFFDF2","B12924"),
    v("Soda", "D4F3EA","64C4CB","FFE683","0D3451","122C38","EAFEFA","0D4863"),
    v("Cherry", "FFEEE5","F4A294","FFCEAA","A22533","41252B","FFFBF5","982531"),
    v("Print", "ECE9D9","DDD9CC","D4DBB6","233323","1B2823","F8F6E8","344D38"),
  ],
  daily: [
    v("Cream","F8F5EB","F8F5EB","F2ECDB","26241E","25221C","FDFBF4","534830"),
    v("Ink blue","F4F8FC","F4F8FC","DCEAFB","0D3569","10233C","F5F9FE","134789"),
    v("Matcha","F1F5EF","F1F5EF","DCEAD9","245B40","18291F","F6FBF4","1D593A"),
    v("Rose","FFF6F6","FFF6F6","F9DFE3","912749","2F151B","FFF7F7","982548"),
  ],
  bloom: [
    v("Sakura","FFF5F3","F4DBE6","FFF4F6","B53869","361A27","FFF7F9","B03363"),
    v("Garden","FBF5E6","D9F1E0","F4FFF9","16795C","1D2A1E","F8FDF7","176745"),
    v("Wisteria","FFF8F2","E3D9FF","F8F5FF","6643BF","241E38","F9F6FF","6843AB"),
    v("Ocean","F0FCF8","C9E4F7","FAFFFF","0E69AB","142C39","F7FCFD","165A8B"),
  ],
  porcelain: [
    v("Celadon","EFF5EE","D9E8E1","DBECE6","16594B","12332C","F8FCF9","176354"),
    v("Pearl","FAF9F7","E8E5E2","F4E9DC","443C35","2D211A","FDFBF8","725339"),
    v("China","F6F8FD","DBE6F5","D9E8FF","123A92","0E2656","F5F8FD","113DAB"),
  ],
  stack: [
    v("Signal","EDEBE5","FAFAF7","202122","FF602C","221E19","F8F4EE","A43812"),
    v("Sulfur","EEEEED","FBFBF9","212120","F0DA37","24221B","F7F7F5","736306"),
    v("Acid","EAECE7","F9FBF5","181B18","ACEE48","142014","F9FBF7","356813"),
    v("Ultramarine","E9ECF3","FBFBFB","191C24","1F49D8","181D31","F1F3FC","2145CB"),
    v("Black","18191B","242528","FEFCF5","32BEFC","F3F6FA","202125","54D0FE"),
  ],
  halo: [
    v("Ultraviolet","0D0A18","321F53","362459","CBB5FF","F9F5FF","211732","E2B9FF"),
    v("Ion","081419","163A48","173C4D","8CE9EF","EEFEFF","0D2631","83EDEF"),
    v("Infrared","1D080F","4B1F2D","552232","FFA59A","FFF2F5","35151D","F7A3A0"),
  ],
  eight: [
    v("Handheld","29392C","44533A","D4EF80","BDE468","EDFFC3","283D2C","D4EF80"),
    v("Arcade","091531","221942","40F5EA","E388FB","F4FBFF","17173F","40F5EA"),
    v("Cartridge","261223","341526","FF8942","FFF0A2","FFF7DC","341925","FFB455"),
    v("Ice","111D38","1A295A","8FC9FF","E5F9FF","EEF8FF","17294B","87DCFF"),
  ],
  terminal: [
    v("Amber","130F09","15120B","FFBA55","F7AD40","FFE5BF","19140C","FFBA55"),
    v("Phosphor","070F0B","08140B","63FA99","A5FFC3","C8F7D8","0A1810","63FA99"),
    v("Paper","15181C","1C2023","EFF1EA","E5E8E7","EFF1EA","1B1D22","E6E9DE"),
    v("Cyan","09131B","0C1D26","76DEEE","9DEDF2","DAF9FF","0B1B22","81E6F1"),
  ],
  standard: [
    v("Silver","EDEFF3","EDEFF3","DCE1EC","252831","1B2230","F8FAFF","30405C"),
    v("Charcoal","101113","22242A","41444E","F1F2F4","EAEFF2","1E2025","C0CAD5"),
  ],
};

export function variationsFor(id: string | undefined): Variation[] {
  return id && Object.hasOwn(variations, id) ? variations[id as keyof typeof variations] : variations.standard;
}
