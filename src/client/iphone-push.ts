// Apple mobile browsers only permit Web Push from an installed web app.
// Keep prompting tied to an explicit tap. Permission alone is NOT enrollment.
import { ApiError, apiPost, type HealthResponse } from "./api";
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

type Note = "checking" | "install" | "demo" | "https" | "setup" | "serverOff" | "denied" | "unsupported"
  | "renew" | "ready" | "on" | "retry" | "syncError" | "stopping" | "origin" | "full";

/** How long to wait for a freshly installed or updated worker to activate. */
export const WORKER_READY_TIMEOUT_MS = 8000;

// Right after the first launch or an update the worker is still installing,
// so getRegistration() has no active worker yet. Wait for `ready` instead of
// reporting a failure, but never hang settings when no worker will arrive.
export async function activeRegistration(
  container: Pick<ServiceWorkerContainer, "getRegistration" | "ready">,
  timeoutMs = WORKER_READY_TIMEOUT_MS,
): Promise<ServiceWorkerRegistration | undefined> {
  const current = await container.getRegistration("/");
  if (current?.active) return current;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), timeoutMs); });
  try {
    const ready = await Promise.race([container.ready, timeout]);
    return ready?.active ? ready : undefined;
  } finally {
    clearTimeout(timer);
  }
}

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

  sync(button: HTMLButtonElement, label: HTMLElement, hint: HTMLElement, forget: HTMLButtonElement): void {
    // The switch shows whether alerts will actually arrive. A device that is
    // still enrolled while the server has Web Push turned off receives
    // nothing, so it reads OFF and explains why instead of a stale ON.
    // Likewise when iOS notification permission was revoked (nothing can be
    // shown) or the server refuses this address or has no free device slot
    // (nothing is enrolled): a lingering browser subscription must not read as ON.
    const revoked = typeof Notification !== "undefined" && Notification.permission === "denied";
    const on = !!this.subscription && !revoked
      && this.state !== "serverOff" && this.state !== "denied" && this.state !== "origin" && this.state !== "full";
    button.setAttribute("aria-checked", String(on));
    label.textContent = on ? "ON" : this.state === "serverOff" ? t("phonePush.serverOffShort")
      : this.state === "retry" || this.state === "checking" ? "—" : "OFF";
    button.disabled = this.busy || (!on && this.state !== "ready");
    // A momentary busy state must not flash the "unavailable" look.
    button.setAttribute("aria-busy", String(this.busy));
    button.dataset.pushState = this.state;
    hint.hidden = false;
    hint.textContent = t(`phonePush.${this.state === "stopping" && revoked ? "stoppingDenied" : this.state}`);
    // With permission revoked the switch is unavailable, so removal gets its
    // own control. It needs the server to be reachable for Web Push: without
    // a key only the browser handle would go and the server entry would stay.
    forget.hidden = !(revoked && this.subscription && this.publicKey
      && (this.state === "denied" || this.state === "stopping"));
    forget.disabled = this.busy;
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

  private failure(error?: unknown): Note {
    if (this.stopping) return "stopping";
    // push_origin: not HTTPS. bad_origin: the shared guard refused an origin
    // outside the allowlist (e.g. a proxy that rewrites Host to an allowed one).
    if (error instanceof ApiError && (error.code === "push_origin" || error.code === "bad_origin")) return "origin";
    if (error instanceof ApiError && error.code === "push_limit") return "full";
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
    } catch (e) {
      this.state = this.failure(e);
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

    const reg = await activeRegistration(navigator.serviceWorker);
    if (!reg) return this.failure();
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
    if (Notification.permission === "denied") return this.idleState();
    // Keep the browser enrollment: alerts resume once the operator turns
    // Web Push back on with the same key. Until then nothing is delivered.
    if (!this.publicKey) return "serverOff";

    const previous = sub.options.applicationServerKey;
    if (previous) {
      const bytes = new Uint8Array(previous);
      const expected = toBytes(this.publicKey);
      if (bytes.length !== expected.length || expected.some((b, i) => bytes[i] !== b)) return "renew";
    }
    try {
      await this.save(sub, true);
    } catch (e) {
      // No slot on the server, so this grant delivers nothing. Releasing it
      // lets a later tap enroll again once a slot is free.
      if (e instanceof ApiError && e.code === "push_limit") await this.release(sub);
      throw e;
    }
    setNotificationPreference(true);
    return "on";
  }

  /** Drop a browser grant the server refused to hold. A failed unsubscribe keeps the handle. */
  private async release(sub: PushSubscription): Promise<void> {
    if (!await sub.unsubscribe().catch(() => false)) return;
    this.subscription = undefined;
    setNotificationPreference(false);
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

  /** Remove a leftover enrollment while the switch is unavailable (permission revoked). */
  async forget(): Promise<boolean> {
    if (this.busy || !this.subscription || !this.publicKey) return false;
    this.busy = true;
    this.redraw();
    try {
      this.state = await this.remove(this.subscription);
      return !this.stopping;
    } catch (e) {
      this.state = this.failure(e);
      return false;
    } finally {
      this.finish();
    }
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
      try {
        await this.save(sub, true);
      } catch (e) {
        // The server refused this device (origin or device limit): drop the
        // unused browser grant so the switch returns to a truthful OFF.
        if (e instanceof ApiError && (e.code === "push_origin" || e.code === "bad_origin" || e.code === "push_limit")) {
          await this.release(sub);
        }
        throw e;
      }
      setNotificationPreference(true);
      this.state = "on";
      return true;
    } catch (e) {
      this.state = this.failure(e);
      return false;
    } finally {
      this.finish();
    }
  }
}
