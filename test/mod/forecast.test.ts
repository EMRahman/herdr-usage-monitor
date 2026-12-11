import { describe, expect, test } from "bun:test";
import { forecast, light, outlook, roundRunOut } from "../../herdr-app/mods/usage-monitor/pace.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const now = Date.parse("2026-11-24T09:30:00Z");
const at = (ms: number) => new Date(now + ms).toISOString();
const FIVE = 5 * HOUR;
const when = (t: number) => new Date(t).toISOString();

describe("forecast", () => {
  test("projects the use so far to the reset, and lasts when that's under 100%", () => {
    // Halfway through, 30% used: 60% by the reset.
    const f = forecast({ remaining: 70, resetsAt: at(FIVE / 2), length: FIVE, now });
    expect(f.projected).toBeCloseTo(60);
    expect(f.runsOutAt).toBeNull();
  });

  test("says when a window runs out before its reset", () => {
    // Halfway through, 70% used: the last 30% goes in 30/70 of 2.5h.
    const f = forecast({ remaining: 30, resetsAt: at(FIVE / 2), length: FIVE, now });
    expect(f.projected).toBeCloseTo(140);
    expect(f.runsOutAt).toBe(Math.round(now + (30 * 2.5 * HOUR) / 70));
  });

  test("counts at least a tenth of the window as gone, so early use doesn't project wildly", () => {
    // Five minutes in with 5% used: measured over 30 minutes, 50%, not 300%.
    const f = forecast({ remaining: 95, resetsAt: at(FIVE - 5 * MINUTE), length: FIVE, now });
    expect(f.projected).toBeCloseTo(50);
    expect(f.runsOutAt).toBeNull();
  });

  test("has nothing to say without a clock, or with nothing left", () => {
    expect(forecast({ remaining: 50, resetsAt: null, length: FIVE, now })).toEqual({});
    expect(forecast({ remaining: 50, resetsAt: at(HOUR), length: null, now })).toEqual({});
    expect(forecast({ remaining: 50, resetsAt: at(-HOUR), length: FIVE, now })).toEqual({});
    expect(forecast({ remaining: 0, resetsAt: at(HOUR), length: FIVE, now })).toEqual({});
  });

  test("a light carries its forecast, tight ones with little left included", () => {
    const lit = light({ remaining: 8, resetsAt: at(3 * DAY), length: 7 * DAY, now });
    expect(lit.level).toBe("tight");
    expect(lit.runsOutAt).toBeGreaterThan(now);
  });
});

describe("outlook", () => {
  const lit = (remaining: number, msLeft: number, length = FIVE) =>
    light({ remaining, resetsAt: at(msLeft), length, now });

  test("a recent burst speaks first, with its rate", () => {
    const burn = { perHour: 12.34, runsOutAt: now + 2 * HOUR + 4 * MINUTE };
    expect(outlook(lit(60, FIVE / 2), burn, FIVE, when, now)).toEqual({
      text: `Runs out ~${when(now + 2 * HOUR)} at the recent 12%/h`, warn: true, at: burn.runsOutAt,
    });
    // Once its run-out has passed, the burst is old news.
    expect(outlook(lit(60, FIVE / 2), burn, FIVE, when, burn.runsOutAt + 1)).toBeNull();
  });

  test("otherwise the average pace says when it runs out", () => {
    const out = outlook(lit(30, FIVE / 2), null, FIVE, when);
    expect(out?.warn).toBe(true);
    expect(out?.text).toMatch(/^Runs out ~.* at this pace$/);
  });

  test("an untapped window says how much would go unused", () => {
    // Halfway through with 10% used: 20% by the reset.
    expect(outlook(lit(90, FIVE / 2), null, FIVE, when)).toEqual({ text: "≈80% unused at this pace", warn: false });
    expect(outlook(lit(100, FIVE - 5 * MINUTE), null, FIVE, when)).toEqual({ text: "Unused so far", warn: false });
  });

  test("a tight window that lasts says so; one on pace says nothing", () => {
    // 8% left with 15 minutes to go: tight by what's left, but it makes it.
    expect(outlook(lit(8, 15 * MINUTE), null, FIVE, when)).toEqual({ text: "Lasts until the reset at this pace", warn: false });
    expect(outlook(lit(50, FIVE / 2), null, FIVE, when)).toBeNull();
  });

  test("run-out times round to 10 minutes under a day, else to the half hour", () => {
    const t = Date.parse("2026-11-24T10:14:00Z");
    expect(roundRunOut(t, FIVE)).toBe(Date.parse("2026-11-24T10:10:00Z"));
    expect(roundRunOut(t, 7 * DAY)).toBe(Date.parse("2026-11-24T10:00:00Z"));
  });
});
