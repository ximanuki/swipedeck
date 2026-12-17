// Web Push enrollment for every browser (#411 PR3), generalized from the first iPhone release.
//
// - Route by feature detection (notifyCapability). The UA is used only to decide whether to show the
//   iPhone "Add to Home Screen" guidance; the Android app (WebView bridge) never uses Web Push.
// - Prompting stays tied to an explicit tap: subscribe() is the first await in the tap handler.
// - The server gets the whole subscription (endpoint + p256dh + auth) and answers with an opaque
//   device id. Only that id is kept in localStorage; the endpoint and keys stay with the browser.
// - Every health probe reconciles: a subscription the server does not know is enrolled again, a
//   changed server key or a stale device asks for "off, then on", an interrupted removal is retried.
// - While enrolled and on screen, the page reports itself visible every 20 s so the server does not
//   push to a device that is already showing SwipeDeck.
import { ApiError, apiPost, type HealthResponse } from "./api";
import { setNotificationPreference } from "./feature-utils";
import { hasKey, t } from "./i18n";

export function isAppleMobile(): boolean {
  return typeof navigator !== "undefined" && (/iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1));
}

function installed(): boolean {
  return (navigator as Navigator & { standalone?: boolean }).standalone === true
    || window.matchMedia("(display-mode: standalone)").matches;
}

export type NotifyCapability =
  | "android-app" // SwipeDeck Android app (WebView bridge): native notifications only
  | "push" // secure context + service worker + PushManager + Notification
  | "ios-needs-install" // iPhone / iPad Safari tab: Web Push only from the Home Screen app
  | "needs-https" // not a secure context (e.g. http://100.x.y.z)
  | "page-only" // Notification without PushManager: notifications only while a tab is alive
  | "unsupported";

export interface CapabilityEnv {
  androidBridge: boolean;
  secure: boolean;
  appleMobile: boolean;
  standalone: boolean;
  serviceWorker: boolean;
  pushManager: boolean;
  notification: boolean;
}

/** Pure routing rule (SPEC §5.1). The Android bridge wins even if the WebView ever gains PushManager. */
export function notifyCapability(env: CapabilityEnv): NotifyCapability {
  if (env.androidBridge) return "android-app";
  if (!env.secure) return "needs-https";
  if (env.appleMobile && !env.standalone) return "ios-needs-install";
  if (!env.notification || !env.serviceWorker) return "unsupported";
  if (!env.pushManager) return "page-only";
  return "push";
}

/**
 * True inside the SwipeDeck Android app. Any `SwipedeckAndroid` bridge counts — today's app exposes
 * only speech / theme methods, and the notification methods arrive later (PR4) — so the WebView
 * never subscribes to Web Push on its own (EVAL_411_PR3 P2-8).
 */
export function hasAndroidBridge(w: unknown): boolean {
  const bridge = (w as { SwipedeckAndroid?: unknown } | null | undefined)?.SwipedeckAndroid;
  return (typeof bridge === "object" && bridge !== null) || typeof bridge === "function";
}

/** The app's bridge can open its own settings screen (APK 0.5.0+: `openSettings`, where notifications are switched on). */
export function androidCanOpenSettings(w: unknown): boolean {
  try {
    const bridge = (w as { SwipedeckAndroid?: { openSettings?: unknown } } | null | undefined)?.SwipedeckAndroid;
    return !!bridge && typeof bridge.openSettings === "function";
  } catch {
    return false;
  }
}

/** Opens the Android app's settings screen. False when this is not the app or the app is too old. */
export function openAndroidAppSettings(w: unknown = typeof window !== "undefined" ? window : undefined): boolean {
  if (!androidCanOpenSettings(w)) return false;
  try {
    (w as { SwipedeckAndroid: { openSettings: () => void } }).SwipedeckAndroid.openSettings();
    return true;
  } catch {
    return false;
  }
}

export function isAndroid(): boolean {
  return typeof navigator !== "undefined" && /Android/.test(navigator.userAgent);
}

export function currentCapabilityEnv(): CapabilityEnv {
  return {
    androidBridge: hasAndroidBridge(typeof window !== "undefined" ? window : undefined),
    secure: typeof isSecureContext === "boolean" ? isSecureContext : typeof location !== "undefined" && location.protocol === "https:",
    appleMobile: isAppleMobile(),
    standalone: typeof window !== "undefined" && installed(),
    serviceWorker: typeof navigator !== "undefined" && "serviceWorker" in navigator,
    pushManager: typeof PushManager !== "undefined",
    notification: typeof Notification !== "undefined",
  };
}

function toBytes(encoded: string): Uint8Array<ArrayBuffer> {
  const value = atob(encoded.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(value, c => c.charCodeAt(0));
}

export type Note = "checking" | "install" | "demo" | "https" | "setup" | "serverOff" | "denied" | "unsupported"
  | "pageOnly" | "android" | "renew" | "ready" | "on" | "retry" | "syncError" | "stopping" | "origin" | "full"
  // The permission prompt was closed without "Allow" (permission still "default"): the switch stays usable.
  | "dismissed"
  // Allowed, but the browser's push service refused to register (e.g. a browser without one): open-tab only.
  | "pushFailed";

/** States in which a tap can turn the switch on. */
const TAPPABLE: ReadonlySet<Note> = new Set(["ready", "dismissed"]);

/** States in which a desktop / Android browser falls back to notifications from an open tab only. */
const PAGE_FALLBACK: ReadonlySet<Note> = new Set(["demo", "https", "setup", "pageOnly", "unsupported", "pushFailed"]);

/** How long to wait for a freshly installed or updated worker to activate. */
export const WORKER_READY_TIMEOUT_MS = 8000;
/** Presence heartbeat while the page is on screen (the server forgets a device after 45 s). */
export const PRESENCE_INTERVAL_MS = 20_000;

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

// Keep only the owner's intent and the server-issued device id here. The browser owns the
// capability URL and the subscription keys: never copy them into localStorage.
const STOP_KEY = "swipedeck.phonePush.stopPending";
export const PUSH_ID_KEY = "swipedeck.push.id";
const DEVICE_ID = /^[A-Za-z0-9_-]{16,64}$/;

function storageGet(key: string): string | null {
  try { return localStorage.getItem(key); }
  catch { return null; }
}
function storageSet(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch { /* Private mode: the next health probe enrolls again and returns the same id. */ }
}
function pendingStop(): boolean {
  return storageGet(STOP_KEY) === "1";
}

/** The id this browser received when it enrolled (used for presence and the test notification). */
export function storedDeviceId(): string | null {
  const id = storageGet(PUSH_ID_KEY);
  return id && DEVICE_ID.test(id) ? id : null;
}

function platformOf(apple: boolean): "ios-pwa" | "android-chrome" | "desktop" {
  if (apple) return "ios-pwa";
  return typeof navigator !== "undefined" && /Android/.test(navigator.userAgent) ? "android-chrome" : "desktop";
}

interface EnrollResponse { ok?: boolean; id?: unknown; stale?: unknown }

export class WebPushClient {
  private state: Note = "checking";
  private publicKey = "";
  private manager?: PushManager;
  private subscription?: PushSubscription;
  private busy = false;
  private stopping = pendingStop();
  private queuedHealth?: HealthResponse;
  /** The queued refresh came from the settings sheet (it must run even when nothing needs recovery). */
  private queuedInteractive = false;
  /** The running reconcile is a background health probe, not the settings sheet. */
  private background = false;
  private presenceTimer?: ReturnType<typeof setInterval>;
  /** The push service refused to register in this page's life (a reload tries again). */
  private pushBroken = false;
  readonly apple: boolean;

  constructor(private redraw: () => void, opts: { apple?: boolean } = {}) {
    this.apple = opts.apple ?? isAppleMobile();
  }

  get current(): Note {
    return this.state;
  }

  get needsRecovery(): boolean {
    return this.stopping || this.state === "syncError" || this.state === "retry";
  }

  /** A desktop / Android browser without usable Web Push keeps the open-tab notification switch. */
  get pageFallback(): boolean {
    return !this.apple && PAGE_FALLBACK.has(this.state);
  }

  /** Text for the hint under the switch (desktop wording where it differs from the iPhone one). */
  hintKey(): string {
    const revoked = typeof Notification !== "undefined" && Notification.permission === "denied";
    let state: string = this.state === "stopping" && revoked ? "stoppingDenied" : this.state;
    // An app without `openSettings` cannot open its settings from here: say how to reach them by hand.
    if (state === "android" && !androidCanOpenSettings(typeof window !== "undefined" ? window : undefined)) state = "androidManual";
    if (!this.apple && isAndroid() && hasKey(`androidWeb.${state}`)) return `androidWeb.${state}`;
    const desktop = `webPush.${state}`;
    return !this.apple && hasKey(desktop) ? desktop : `phonePush.${state}`;
  }

  private on(): boolean {
    const revoked = typeof Notification !== "undefined" && Notification.permission === "denied";
    return !!this.subscription && !revoked
      && this.state !== "serverOff" && this.state !== "denied" && this.state !== "origin" && this.state !== "full";
  }

  /**
   * The switch cannot be turned on (or off) by a tap right now: app, blocked, needs install, etc.
   * The row still answers a tap — with the reason and the next step — instead of being a dead control.
   */
  get unavailable(): boolean {
    return !this.busy && this.state !== "checking" && !this.pageFallback && !this.on() && !TAPPABLE.has(this.state);
  }

  private rememberStop(value: boolean): void {
    this.stopping = value;
    storageSet(STOP_KEY, value ? "1" : null);
  }

  sync(button: HTMLButtonElement, label: HTMLElement, hint: HTMLElement, forget: HTMLButtonElement, test?: HTMLButtonElement): void {
    hint.hidden = false;
    hint.textContent = t(this.hintKey());
    if (test) test.hidden = this.state !== "on";
    if (this.pageFallback) {
      // The caller draws the open-tab switch; only the explanation comes from here.
      forget.hidden = true;
      return;
    }
    // The switch shows whether alerts will actually arrive. A device that is
    // still enrolled while the server has Web Push turned off receives
    // nothing, so it reads OFF and explains why instead of a stale ON.
    // Likewise when notification permission was revoked (nothing can be
    // shown) or the server refuses this address or has no free device slot
    // (nothing is enrolled): a lingering browser subscription must not read as ON.
    const revoked = typeof Notification !== "undefined" && Notification.permission === "denied";
    const on = this.on();
    button.setAttribute("aria-checked", String(on));
    label.textContent = on ? "ON" : this.state === "serverOff" ? t("phonePush.serverOffShort")
      : this.state === "retry" || this.state === "checking" ? "—" : "OFF";
    // Only a running check makes the row inert. An unavailable switch stays focusable and tappable
    // (aria-disabled), so a tap can say why it does not turn on and what to do next.
    button.disabled = this.busy || this.state === "checking";
    button.setAttribute("aria-disabled", String(this.unavailable));
    // A momentary busy state must not flash the "unavailable" look.
    button.setAttribute("aria-busy", String(this.busy));
    button.dataset.pushState = this.state;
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
    this.beat();
    const next = this.queuedHealth;
    const interactive = this.queuedInteractive;
    this.queuedHealth = undefined;
    this.queuedInteractive = false;
    if (next && (this.needsRecovery || interactive)) void this.refresh(next, { background: !interactive });
  }

  private idleState(): Note {
    if (Notification.permission === "denied") return "denied";
    return this.publicKey ? "ready" : "setup";
  }

  private failure(error?: unknown): Note {
    if (this.stopping) return "stopping";
    // push_origin: not HTTPS / loopback. bad_origin: the shared guard refused an origin
    // outside the allowlist (e.g. a proxy that rewrites Host to an allowed one).
    if (error instanceof ApiError && (error.code === "push_origin" || error.code === "bad_origin")) return "origin";
    if (error instanceof ApiError && (error.code === "too_many_devices" || error.code === "push_limit")) return "full";
    if (this.subscription) return "syncError";
    return typeof Notification !== "undefined" && Notification.permission === "denied" ? "denied" : "retry";
  }

  /**
   * Reconciles the browser subscription with the server. `background` marks a health probe made
   * while the user is not looking at settings: a refusal is then reported but the browser grant is
   * kept, so the explanation is still there when settings opens (which releases it).
   */
  async refresh(health: HealthResponse | null, opts: { background?: boolean } = {}): Promise<void> {
    // Serialize writes so a late restore cannot undo an explicit removal.
    if (this.busy) {
      if (health) {
        this.queuedHealth = health;
        if (!opts.background) this.queuedInteractive = true;
      }
      return;
    }
    this.background = opts.background === true;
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
    // PushManager is read from the registration below (the global may be missing in a worker-less test).
    const capability = notifyCapability({ ...currentCapabilityEnv(), appleMobile: this.apple, pushManager: true });
    if (capability === "android-app") return "android";
    if (capability === "needs-https") return "https";
    if (capability === "ios-needs-install") return "install";
    if (capability === "unsupported") return "unsupported";
    if (capability === "page-only") return "pageOnly";

    this.publicKey = typeof health.webPushKey === "string" ? health.webPushKey : "";
    // Outside Apple, a server without Web Push leaves the open-tab switch: answer from the current
    // registration without waiting for a worker (one that never activates would hold the switch).
    const reg = !this.apple && !this.publicKey
      ? await navigator.serviceWorker.getRegistration("/").catch(() => undefined)
      : await activeRegistration(navigator.serviceWorker);
    if (!reg) return this.apple ? this.failure() : this.publicKey ? "pageOnly" : "setup";
    if (!reg.pushManager) return this.apple ? "unsupported" : "pageOnly";
    this.manager = reg.pushManager;
    const sub = await this.manager.getSubscription();
    this.subscription = sub ?? undefined;
    if (!sub) {
      this.rememberStop(false);
      storageSet(PUSH_ID_KEY, null);
      // Keep explaining the failed registration (and keep the open-tab switch the owner turned on).
      if (this.pushBroken) return "pushFailed";
      // Desktop keeps the open-tab preference when the server has Web Push off (page fallback).
      if (this.apple || this.publicKey) setNotificationPreference(false);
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
    let saved: EnrollResponse;
    try {
      saved = await this.save(sub, true);
    } catch (e) {
      // No slot on the server, so this grant delivers nothing. Releasing it
      // lets a later tap enroll again once a slot is free (only once settings
      // shows why; a background probe keeps it so the reason survives).
      if (!this.background && e instanceof ApiError && (e.code === "too_many_devices" || e.code === "push_limit")) await this.release(sub);
      throw e;
    }
    setNotificationPreference(true);
    // The push service refused our credentials for this subscription: only a new one helps.
    return saved.stale === true ? "renew" : "on";
  }

  /** Drop a browser grant the server refused to hold. A failed unsubscribe keeps the handle. */
  private async release(sub: PushSubscription): Promise<void> {
    if (!await sub.unsubscribe().catch(() => false)) return;
    this.subscription = undefined;
    storageSet(PUSH_ID_KEY, null);
    setNotificationPreference(false);
  }

  private async save(sub: PushSubscription, enabled: boolean): Promise<EnrollResponse> {
    const opts = { keepalive: false, signal: AbortSignal.timeout(10_000) };
    if (!enabled) return apiPost<EnrollResponse>("/api/web-push", { endpoint: sub.endpoint, enabled: false }, opts);
    const json = typeof sub.toJSON === "function" ? sub.toJSON() : undefined;
    const keys = json?.keys;
    // v2 body with the encryption keys; a browser without them falls back to the v1 body
    // (payload-free alerts for new questions only).
    const body = keys?.p256dh && keys?.auth
      ? { enabled: true, key: this.publicKey, subscription: { endpoint: sub.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, platform: platformOf(this.apple) }
      : { enabled: true, key: this.publicKey, endpoint: sub.endpoint };
    const res = await apiPost<EnrollResponse>("/api/web-push", body, opts);
    if (typeof res?.id === "string" && DEVICE_ID.test(res.id)) storageSet(PUSH_ID_KEY, res.id);
    return res;
  }

  private async remove(sub: PushSubscription): Promise<Note> {
    // Keep the browser's handle until the server acknowledges removal. If
    // either step fails the next health probe repeats the idempotent delete.
    this.rememberStop(true);
    if (this.publicKey) await this.save(sub, false);
    storageSet(PUSH_ID_KEY, null);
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
    if (this.busy || !this.manager || (!this.subscription && !TAPPABLE.has(this.state))) return false;
    this.busy = true;
    this.redraw();
    try {
      if (this.subscription) {
        this.state = await this.remove(this.subscription);
        return !this.stopping;
      }
      // Calling subscribe directly in the tap handler preserves the user activation (iOS requires it;
      // Chrome asks for notification permission here as well).
      let sub: PushSubscription;
      try {
        sub = await this.manager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(this.publicKey) });
      } catch (e) {
        // Notifications are allowed, yet the browser could not register with its push service
        // ("AbortError: Registration failed - push service not available"). Nothing the owner does
        // on this page fixes that: say so, and keep notifications while the tab is open instead.
        if (!(e instanceof DOMException) || e.name === "NotAllowedError" || Notification.permission !== "granted") throw e;
        if (!this.apple) {
          this.pushBroken = true;
          setNotificationPreference(true);
        }
        this.state = "pushFailed";
        return false;
      }
      this.subscription = sub;
      try {
        await this.save(sub, true);
      } catch (e) {
        // The server refused this device (origin or device limit): drop the
        // unused browser grant so the switch returns to a truthful OFF.
        if (e instanceof ApiError && (e.code === "push_origin" || e.code === "bad_origin" || e.code === "too_many_devices" || e.code === "push_limit")) {
          await this.release(sub);
        }
        throw e;
      }
      setNotificationPreference(true);
      this.state = "on";
      return true;
    } catch (e) {
      this.state = this.dismissed(e) ? "dismissed" : this.failure(e);
      return false;
    } finally {
      this.finish();
    }
  }

  /** subscribe() refused because the prompt was closed without an answer (not blocked, not a network error). */
  private dismissed(error: unknown): boolean {
    return !this.subscription && !this.stopping
      && typeof Notification !== "undefined" && Notification.permission === "default"
      && error instanceof DOMException && error.name === "NotAllowedError";
  }

  /** Settings "send a test notification": only to this device's own enrollment. */
  async sendTest(): Promise<boolean> {
    if (typeof Notification !== "undefined" && Notification.permission === "denied") {
      if (this.state !== "denied") {
        this.state = "denied";
        this.redraw();
      }
      return false;
    }
    const id = storedDeviceId();
    if (!id || this.state !== "on") return false;
    try {
      await apiPost("/api/notify/test", { id }, { keepalive: false, signal: AbortSignal.timeout(10_000) });
      return true;
    } catch {
      return false;
    }
  }

  /** Starts the presence heartbeat (once). */
  startPresence(): void {
    if (this.presenceTimer || typeof document === "undefined") return;
    document.addEventListener("visibilitychange", () => this.beat());
    this.presenceTimer = setInterval(() => {
      if (document.visibilityState === "visible") this.beat();
    }, PRESENCE_INTERVAL_MS);
  }

  private beat(): void {
    if (!this.presenceTimer || this.state !== "on" || typeof document === "undefined") return;
    const id = storedDeviceId();
    if (!id) return;
    const visible = document.visibilityState === "visible";
    // keepalive lets the "hidden" report leave while the page is being backgrounded.
    void apiPost("/api/notify/presence", { id, visible }, { keepalive: !visible }).catch(() => {});
  }
}
