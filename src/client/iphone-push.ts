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

type Note = "checking" | "install" | "demo" | "https" | "setup" | "denied" | "unsupported" | "renew" | "ready" | "on" | "retry";

export class PhoneNotifications {
  private state: Note = "checking";
  private publicKey = "";
  private manager?: PushManager;
  private subscription?: PushSubscription;
  private generation = 0;
  private busy = false;

  constructor(private redraw: () => void) {}

  sync(button: HTMLButtonElement, label: HTMLElement, hint: HTMLElement): void {
    const on = !!this.subscription;
    button.setAttribute("aria-checked", String(on));
    label.textContent = on ? "ON" : "OFF";
    button.disabled = this.busy || (!on && this.state !== "ready");
    hint.hidden = false;
    hint.textContent = t(`phonePush.${this.state}`);
  }

  async refresh(health: HealthResponse | null): Promise<void> {
    if (this.busy) return;
    const generation = ++this.generation;
    const show = (note: Note, subscription?: PushSubscription) => {
      if (this.generation !== generation) return;
      this.subscription = subscription;
      this.state = note;
      this.redraw();
    };
    if (!health) return show("retry");
    if (health.demoMode || health.liveEnabled === false) return show("demo");
    if (location.protocol !== "https:") return show("https");
    if (!installed()) return show("install");
    if (!("serviceWorker" in navigator) || typeof Notification === "undefined") return show("unsupported");
    const key = typeof health.webPushKey === "string" ? health.webPushKey : "";
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      if (!reg?.active) return show("retry");
      if (!reg.pushManager) return show("unsupported");
      const subscription = await reg.pushManager.getSubscription();
      if (this.generation !== generation) return;
      this.manager = reg.pushManager;
      this.publicKey = key;
      if (Notification.permission === "denied") return show("denied", subscription ?? undefined);
      if (!key) return show("setup", subscription ?? undefined);
      if (subscription) {
        const previous = subscription.options.applicationServerKey;
        if (previous) {
          const bytes = new Uint8Array(previous);
          const expected = toBytes(key);
          if (bytes.length !== expected.length || expected.some((b, i) => bytes[i] !== b)) {
            return show("renew", subscription);
          }
        }
        // Restore the same, previously authorized subscription after server restart.
        await this.save(subscription, true);
        return show("on", subscription);
      }
      show("ready");
    } catch { show("retry"); }
  }

  private save(sub: PushSubscription, enabled: boolean): Promise<unknown> {
    return apiPost("/api/web-push", { endpoint: sub.endpoint, enabled, key: this.publicKey }, { keepalive: false });
  }

  async toggle(): Promise<boolean> {
    if (this.busy || !this.manager || (!this.subscription && this.state !== "ready")) return false;
    ++this.generation;
    this.busy = true;
    this.redraw();
    try {
      if (this.subscription) {
        const old = this.subscription;
        await old.unsubscribe();
        this.subscription = undefined;
        setNotificationPreference(false);
        this.state = !this.publicKey ? "setup" : Notification.permission === "denied" ? "denied" : "ready";
        if (this.publicKey) await this.save(old, false);
      } else {
        // Calling subscribe directly in the tap handler preserves iOS user activation.
        const sub = await this.manager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(this.publicKey) });
        try {
          await this.save(sub, true);
        } catch (err) {
          await sub.unsubscribe().catch(() => {});
          throw err;
        }
        this.subscription = sub;
        setNotificationPreference(true);
        this.state = "on";
      }
      return true;
    } catch {
      this.state = Notification.permission === "denied" ? "denied" : "retry";
      return false;
    } finally {
      this.busy = false;
      this.redraw();
    }
  }
}
