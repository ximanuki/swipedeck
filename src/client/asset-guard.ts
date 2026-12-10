// Stale-bundle guard: the server advertises the client bundle hash it serves (`assetVersion` in
// GET /api/health and the SSE `connected` event). A PWA still running an older bundle reloads itself
// once, and only while nothing is in flight: no open sheet / drawer / viewer, no pending undo-window
// action and no unsent draft. Otherwise the reload waits until everything has closed and settled.
// A sessionStorage marker allows at most one reload per server version (no reload loops).

export const RELOAD_MARK_KEY = "swipedeck.assetReloadFor";

export interface ReloadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface AssetGuardDeps {
  /** ASSET_VERSION compiled into this bundle. */
  current: string;
  /** sessionStorage (null when unavailable: then the guard never reloads, so it can never loop). */
  storage: ReloadStorage | null;
  /** True when a reload would lose nothing (no sheet, pending action or draft). */
  isIdle: () => boolean;
  reload: () => void;
  /** Called once per version when the reload has to wait for the owner to finish. */
  onDeferred?: () => void;
}

function defaultSessionStorage(): ReloadStorage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export class AssetVersionGuard {
  /** True once a newer server bundle was seen and the reload still waits for an idle moment. */
  reloadPending = false;
  private target: string | null = null;
  private deferredNotified: string | null = null;
  private readonly deps: AssetGuardDeps;

  constructor(deps: Omit<AssetGuardDeps, "storage"> & { storage?: ReloadStorage | null }) {
    this.deps = { ...deps, storage: deps.storage === undefined ? defaultSessionStorage() : deps.storage };
  }

  /** Feeds a server-reported `assetVersion` (any value; non-strings are ignored). */
  observe(serverVersion: unknown): void {
    if (typeof serverVersion !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(serverVersion)) return;
    if (serverVersion === this.deps.current) {
      this.reloadPending = false;
      this.target = null;
      return;
    }
    if (this.alreadyReloadedFor(serverVersion)) return;
    this.target = serverVersion;
    this.reloadPending = true;
    this.check();
  }

  /** Reloads now if a reload is pending and the app is idle; call whenever something closes or settles. */
  check(): void {
    const target = this.target;
    if (!this.reloadPending || !target) return;
    if (!this.deps.isIdle()) {
      if (this.deferredNotified !== target) {
        this.deferredNotified = target;
        this.deps.onDeferred?.();
      }
      return;
    }
    // Mark first: if the mark cannot be written, never reload (a loop breaker that cannot record
    // its state must fail closed).
    try {
      if (!this.deps.storage) return;
      this.deps.storage.setItem(RELOAD_MARK_KEY, target);
      if (this.deps.storage.getItem(RELOAD_MARK_KEY) !== target) return;
    } catch {
      return;
    }
    this.reloadPending = false;
    this.target = null;
    this.deps.reload();
  }

  private alreadyReloadedFor(version: string): boolean {
    try {
      return this.deps.storage?.getItem(RELOAD_MARK_KEY) === version;
    } catch {
      return true;
    }
  }
}
