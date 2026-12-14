// Share ids and chrome colors between the pre-paint bootstrap, picker and editor.
export const surfaces = [
  { id: "daily", name: "Daily", mode: "light", canvas: "#FFFFFF" },
  { id: "mist", name: "Mist", mode: "dark", canvas: "#252B2B" },
  { id: "bloom", name: "Bloom", mode: "light", canvas: "#F3F0EF" },
  { id: "night", name: "Night", mode: "dark", canvas: "#11151C" },
  { id: "dawn", name: "Dawn", mode: "light", canvas: "#E3EBF2" },
  { id: "marine", name: "Marine", mode: "dark", canvas: "#334D64" },
  { id: "carbon", name: "Carbon", mode: "dark", canvas: "#111114" },
  { id: "sky", name: "Sky", mode: "dark", canvas: "#526F89" },
  { id: "porcelain", name: "Porcelain", mode: "light", canvas: "#F0F1F4" },
  { id: "halo", name: "Halo", mode: "dark", canvas: "#0D0D13" },
  { id: "stack", name: "Stack", mode: "light", canvas: "#E7E6E1" },
  { id: "eight", name: "8-Bit", mode: "dark", canvas: "#17142C" },
  { id: "onair", name: "On Air", mode: "light", canvas: "#FFF3D1" },
  { id: "terminal", name: "Terminal", mode: "dark", canvas: "#0B100F" },
] as const;
export type SurfaceId = typeof surfaces[number]["id"];
export const SURFACE_KEY = "swipedeck.design";
export function findSurface(id: string | undefined | null) {
  return surfaces.find((s) => s.id === id);
}
export const designs = [...surfaces, { id: "standard", name: "Standard", mode: "dark", canvas: "#080809" }] as const;
