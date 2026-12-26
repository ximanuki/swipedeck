// Who may use which `/api/inbox/*` route, and whose data the route may touch (#421 U7).

import type { AgentTokenScope } from "../shared/agent-tokens";

/**
 * - `own`: the handler limits both reads and writes to records of the authenticated agent.
 * - `shared`: one record set for every agent by design (the owner's lexicon). Nothing in it belongs to an
 *   agent, so there is nothing to limit.
 */
export type InboxRouteReach = "own" | "shared";

export interface InboxRouteAccess {
  /** `:id` stands for exactly one path segment. */
  readonly path: `/api/inbox/${string}`;
  /** Any one of these scopes opens the route to a per-agent token. */
  readonly scopes: readonly AgentTokenScope[];
  /** Reach per method. A method missing here is refused for per-agent tokens. */
  readonly methods: Readonly<Record<string, InboxRouteReach>>;
}

/**
 * The only way in for per-agent tokens: a route or method missing from this table is closed to them.
 * Scopes decide what an agent may do, never whose data it sees; every `own` line needs a cross-agent
 * check in tests/unit/agent-tokens-access.test.ts, which fails for a line it does not know.
 */
export const INBOX_ROUTE_ACCESS: readonly InboxRouteAccess[] = [
  { path: "/api/inbox/health", scopes: ["health"], methods: { GET: "own" } },
  { path: "/api/inbox/metrics", scopes: ["health"], methods: { GET: "own" } },
  { path: "/api/inbox/chat", scopes: ["chat"], methods: { POST: "own" } },
  { path: "/api/inbox/attachment", scopes: ["chat"], methods: { POST: "own" } },
  { path: "/api/inbox/attachments/:id", scopes: ["asks", "chat"], methods: { GET: "own", HEAD: "own" } },
  { path: "/api/inbox/asks", scopes: ["asks"], methods: { GET: "own", POST: "own" } },
  { path: "/api/inbox/asks/:id", scopes: ["asks"], methods: { GET: "own", DELETE: "own" } },
  { path: "/api/inbox/asks/:id/wait", scopes: ["asks"], methods: { GET: "own" } },
  { path: "/api/inbox/lexicon", scopes: ["lexicon"], methods: { GET: "shared", POST: "shared", PATCH: "shared" } },
  { path: "/api/inbox/lexicon/sync-status", scopes: ["lexicon"], methods: { GET: "shared" } },
  { path: "/api/inbox/clarify-events", scopes: ["clarify"], methods: { GET: "own" } },
  { path: "/api/inbox/clarify-events/:id", scopes: ["clarify"], methods: { PATCH: "own" } },
];

/** The table line for a request path, or null when the route is closed to per-agent tokens. */
export function inboxRouteAccess(path: string): InboxRouteAccess | null {
  const parts = path.split("/");
  return (
    INBOX_ROUTE_ACCESS.find((route) => {
      const want = route.path.split("/");
      return want.length === parts.length && want.every((part, i) => (part === ":id" ? parts[i] !== "" : part === parts[i]));
    }) ?? null
  );
}
