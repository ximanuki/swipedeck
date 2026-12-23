/**
 * Every look the access-token panel can have. `render()` must say for each one whether it is showing
 * (`data-at-states` on the panel), and tests/e2e/agent-tokens-panel.e2e.ts must have a scene for each
 * one: both are `Record<AgentTokensPanelState, …>`, so adding a state here without them fails typecheck.
 */
export const AGENT_TOKENS_PANEL_STATES = [
  "demo",
  "corrupt",
  "readOnly",
  "loadFailed",
  "revealed",
  "copied",
  "copyFailed",
  "creating",
  "agentError",
  "scopeError",
  "createError",
  "listEmpty",
  "statusActive",
  "statusGrace",
  "statusGraceSoon",
  "statusExpired",
  "statusRevoked",
  "rotateOpen",
  "revokeOpen",
  "rowBusy",
  "rowError",
  "legacyOff",
  "legacyConfirm",
  "legacyError",
  "legacyForcedEnv",
  "legacyDisabledEnv",
] as const;

export type AgentTokensPanelState = (typeof AGENT_TOKENS_PANEL_STATES)[number];
