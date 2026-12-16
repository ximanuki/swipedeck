// R2 P2-3: "後で" on a card with a deadline default must bring it back before the deadline, not 30
// minutes later after the default already went ahead or stopped it.
import { describe, expect, test } from "bun:test";
import { SNOOZE_DEADLINE_LEAD_MS, SNOOZE_DURATION_MS, snoozeDurationFor } from "../../src/client/snooze";
import { EN, JA } from "../../src/client/i18n";

const NOW = 1_760_000_000_000;

describe("snoozeDurationFor", () => {
  test("a card without a deadline default keeps the 30-minute snooze", () => {
    expect(snoozeDurationFor({}, NOW)).toBe(SNOOZE_DURATION_MS);
    expect(snoozeDurationFor({ expiresAt: NOW + 2 * 60_000 }, NOW)).toBe(SNOOZE_DURATION_MS);
  });
  test("a deadline default within 30 minutes: back a minute before the deadline", () => {
    const card = { expiresAt: NOW + 2 * 60_000, onTimeout: { action: "recommended" } };
    expect(snoozeDurationFor(card, NOW)).toBe(2 * 60_000 - SNOOZE_DEADLINE_LEAD_MS);
    expect(NOW + snoozeDurationFor(card, NOW)).toBeLessThan(card.expiresAt);
  });
  test("a deadline default further away than 30 minutes keeps 30 minutes", () => {
    expect(snoozeDurationFor({ expiresAt: NOW + 3 * 3600_000, onTimeout: { action: "stop" } }, NOW)).toBe(SNOOZE_DURATION_MS);
  });
  test("under a minute to the deadline: 0 (not snoozed)", () => {
    expect(snoozeDurationFor({ expiresAt: NOW + 30_000, onTimeout: { action: "recommended" } }, NOW)).toBe(0);
    expect(snoozeDurationFor({ expiresAt: NOW - 1, onTimeout: { action: "stop" } }, NOW)).toBe(0);
  });
  test("the notices say when it comes back", () => {
    expect(JA["snooze.hiddenUntilDeadline"]).toContain("期限の 1 分前");
    expect(JA["snooze.tooClose"]).toContain("期限");
    expect(JA["queue.stopped"]).toBe("期限が来て、止まりました");
    expect(EN["queue.stopped"]).toBe("The deadline passed and the card was stopped");
  });
});
