import { t } from "./i18n";

const phases = ["idle", "checking", "current", "available", "deferred", "failed", "downloading", "permission", "installing"] as const;
type Phase = typeof phases[number];
interface State { current: string; name: string; size: number; notes: string; phase: Phase; percent: number }
type Action = "state" | "settings" | "check" | "confirm" | "confirmLater" | "confirmCancel";
interface Bridge { postMessage(action: Action): void; onmessage: (event: MessageEvent) => void }

export function updateBridge(w: unknown): Bridge | null {
  try {
    const page = w as { location: Location; SwipedeckUpdate?: Bridge };
    const bridge = page.SwipedeckUpdate;
    return page.location.protocol === "https:" && typeof bridge?.postMessage === "function" ? bridge : null;
  } catch { return null; }
}

// Native publishes supported=true only after its authenticated release GET and installer checks.
export function updateState(data: unknown): State | null {
  if (typeof data !== "string") return null;
  try {
    const s = JSON.parse(data);
    if (s.supported !== true || !phases.includes(s.phase) ||
        typeof s.current !== "string" || !s.current.trim() || typeof s.name !== "string" || !s.name.trim() ||
        typeof s.notes !== "string" || !Number.isSafeInteger(s.size) || s.size <= 0 ||
        !Number.isInteger(s.percent) || s.percent < 0 || s.percent > 100) return null;
    return s;
  } catch { return null; }
}

let bound: Bridge | null = null;

function send(action: Action): void {
  try { bound?.postMessage(action); } catch { draw(null); }
}

function draw(state: State | null): void {
  const settings = document.getElementById("openSettings")!;
  const existing = document.getElementById("androidUpdate");
  const offer = state && ["available", "deferred"].includes(state.phase);
  settings.toggleAttribute("data-update", !!offer);
  if (!state) {
    existing?.remove();
    return;
  }
  const row = existing ?? document.createElement("section");
  row.id = "androidUpdate";
  row.dataset.phase = state.phase;
  if (!existing) document.getElementById("settingsVersion")!.after(row);
  if (state.phase === "downloading" && row.querySelector("progress")) {
    row.querySelector("progress")!.value = state.percent;
    row.querySelector("output")!.textContent = state.percent + "%";
    return;
  }
  row.replaceChildren();
  const actions = document.createElement("div");
  const add = (key: string, action: Action) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = t("update." + key);
    button.onclick = () => send(action);
    actions.append(button);
  };
  if (offer) {
    const title = document.createElement("strong");
    const size = state.size < 1024 ? state.size + " B" : state.size < 1048576
      ? Math.ceil(state.size / 1024) + " KiB" : (state.size / 1048576).toFixed(1) + " MiB";
    title.textContent = `v${state.current} → v${state.name} · ${size}`;
    row.append(title);
    if (state.notes) {
      const notes = document.createElement("p");
      notes.textContent = state.notes;
      row.append(notes);
    }
    add("install", "confirm");
    add("later", "confirmLater");
  }
  if (state.phase === "downloading") {
    const progress = document.createElement("progress");
    progress.max = 100;
    progress.value = state.percent;
    progress.setAttribute("aria-label", t("update.downloading"));
    const output = document.createElement("output");
    output.textContent = state.percent + "%";
    row.append(progress, output);
    add("cancel", "confirmCancel");
  } else if (state.phase !== "idle" && state.phase !== "available") {
    const status = document.createElement("output");
    status.textContent = t("update." + state.phase);
    row.append(status);
  }
  if (offer || ["idle", "current", "failed"].includes(state.phase)) add("check", "check");
  if (actions.childElementCount) row.append(actions);
}

export function cardsVisible(): void {
  if (bound) return;
  const bridge = updateBridge(window);
  if (!bridge) return;
  try {
    bridge.onmessage = event => draw(updateState(event.data));
    bound = bridge;
    send("state");
  } catch { draw(null); }
}

export function updateSettingsOpened(): void {
  send("settings");
}
