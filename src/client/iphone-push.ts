// Apple mobile browsers only permit Web Push from an installed web app.
// Keep prompting tied to an explicit tap. Permission alone is NOT enrollment.
import { apiPost, type HealthResponse } from "./api";
import { setNotificationPreference } from "./feature-utils";
import { t } from "./i18n";

export function isAppleMobile(): boolean {
  return typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
}

function installed(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
    || window.matchMedia("(display-mode: standalone)").matches;
}

function toBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const value = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(value, c => c.charCodeAt(0));
}

type Note = "checking" | "install" | "demo" | "https" | "setup" | "denied" | "unsupported"
  | "renew" | "ready" | "on" | "retry" | "syncError" | "stopping";

// Keep only the owner's intent here. The browser owns the capability URL.
// Never copy it into localStorage. An interrupted removal must not re-enroll.
const STOP_KEY = "swipedeck.phonePush.stopPending";
function pendingStop(): boolean {
  try { return localStorage.getItem(STOP_KEY) === "1"; }
  catch { return false; }
}

export class PhoneNotifications {
  private state: Note = "checking";
  private publicKey = "";
  private manager?: PushManager;
  private subscription?: PushSubscription;
  private busy = false;
  private stopping = pendingStop();
  private queuedHealth?: HealthResponse;

  constructor(private redraw: () => void) {}

  get needsRecovery(): boolean {
    return this.stopping || this.state === "syncError" || this.state === "retry";
  }

  private rememberStop(value: boolean): void {
    this.stopping = value;
    try {
      if (value) localStorage.setItem(STOP_KEY, "1");
      else localStorage.removeItem(STOP_KEY);
    } catch { /* Private mode can still retry in the current session. */ }
  }

  sync(button: HTMLButtonElement, label: HTMLElement, hint: HTMLElement): void {
    const on = !!this.subscription;
    button.setAttribute("aria-checked", String(on));
    label.textContent = on ? "ON" : this.state === "retry" || this.state === "checking" ? "—" : "OFF";
    button.disabled = this.busy || (!on && this.state !== "ready");
    hint.hidden = false;
    hint.textContent = t(`phonePush.${this.state}`);
  }

  private finish(): void {
    this.busy = false;
    this.redraw();
    const next = this.queuedHealth;
    this.queuedHealth = undefined;
    if (next && this.needsRecovery) void this.refresh(next);
  }

  private idleState(): Note {
    if (Notification.permission === "denied") return "denied";
    return this.publicKey ? "ready" : "setup";
  }

  private failure(): Note {
    if (this.stopping) return "stopping";
    if (this.subscription) return "syncError";
    return typeof Notification !== "undefined" && Notification.permission === "denied" ? "denied" : "retry";
  }

  async refresh(health: HealthResponse | null): Promise<void> {
    // Serialize writes so a late restore cannot undo an explicit removal.
    if (this.busy) {
      if (health) this.queuedHealth = health;
      return;
    }
    this.busy = true;
    this.redraw();
    try {
      this.state = await this.reconcile(health);
    } catch {
      this.state = this.failure();
    } finally {
      this.finish();
    }
  }

  private async reconcile(health: HealthResponse | null): Promise<Note> {
    if (!health) return this.failure();
    if (health.demoMode || health.liveEnabled === false) {
      this.manager = undefined;
      this.subscription = undefined;
      this.publicKey = "";
      return "demo";
    }
    if (location.protocol !== "https:") return "https";
    if (!installed()) return "install";
    if (!("serviceWorker" in navigator) || typeof Notification === "undefined") return "unsupported";

    const reg = await navigator.serviceWorker.getRegistration("/");
    if (!reg?.active) return this.failure();
    if (!reg.pushManager) return "unsupported";
    this.manager = reg.pushManager;
    this.publicKey = typeof health.webPushKey === "string" ? health.webPushKey : "";
    const sub = await this.manager.getSubscription();
    this.subscription = sub ?? undefined;
    if (!sub) {
      this.rememberStop(false);
      setNotificationPreference(false);
      return this.idleState();
    }
    if (this.stopping || pendingStop()) return this.remove(sub);
    if (Notification.permission === "denied" || !this.publicKey) return this.idleState();

    const previous = sub.options.applicationServerKey;
    if (previous) {
      const bytes = new Uint8Array(previous);
      const expected = toBytes(this.publicKey);
      if (bytes.length !== expected.length || expected.some((b, i) => bytes[i] !== b)) return "renew";
    }
    await this.save(sub, true);
    setNotificationPreference(true);
    return "on";
  }

  private save(sub: PushSubscription, enabled: boolean): Promise<unknown> {
    return apiPost("/api/web-push", { endpoint: sub.endpoint, enabled, key: this.publicKey },
      { keepalive: false, signal: AbortSignal.timeout(10_000) });
  }

  private async remove(sub: PushSubscription): Promise<Note> {
    // Keep the browser's handle until the server acknowledges removal. If
    // either step fails the next health probe repeats the idempotent delete.
    this.rememberStop(true);
    if (this.publicKey) await this.save(sub, false);
    if (!await sub.unsubscribe() && await this.manager?.getSubscription()) return "stopping";
    this.subscription = undefined;
    setNotificationPreference(false);
    this.rememberStop(false);
    return this.idleState();
  }

  async toggle(): Promise<boolean> {
    if (this.busy || !this.manager || (!this.subscription && this.state !== "ready")) return false;
    this.busy = true;
    this.redraw();
    try {
      if (this.subscription) {
        this.state = await this.remove(this.subscription);
        return !this.stopping;
      }
      // Calling subscribe directly in the tap handler preserves iOS user activation.
      const sub = await this.manager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(this.publicKey) });
      this.subscription = sub;
      await this.save(sub, true);
      setNotificationPreference(true);
      this.state = "on";
      return true;
    } catch {
      this.state = this.failure();
      return false;
    } finally {
      this.finish();
    }
  }
}
