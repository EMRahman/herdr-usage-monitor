import { expect, test } from "bun:test";
import { adviseUntapped, heldResets, providerDetail, providerSuggestion, resetNote } from "../../herdr-app/mods/usage-monitor/pace.js";
import { localTime } from "../../herdr-app/mods/usage-monitor/time.js";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.parse("2026-11-24T09:26:00Z");
const at = (ms: number) => new Date(now + ms).toISOString();

// A window `elapsed` of the way through its length, with `left` % remaining.
const window = (label: string, length: number, elapsed: number, left: number) =>
  ({ label, used_percent: 100 - left, resets_at: at(length * (1 - elapsed)) });

const claudeReset = (expiresIn: number, extra: Record<string, unknown> = {}) => ({
  id: "full", label: "One full limit reset", left: 1, total: 1, expires_at: at(expiresIn),
  usable_now: true, paused: false, needs_limit: false, ...extra,
});

test("a held reset is quiet while limits are fine and it outlives this week", () => {
  const [entry] = heldResets({
    claude: { windows: [window("5h session", 5 * HOUR, 0.5, 60), window("7d weekly", 7 * DAY, 0.5, 60)],
      limit_resets: [claudeReset(15 * DAY)] },
  }, now);
  expect(entry).toMatchObject({ provider: "claude", count: 1, usable: true, urgent: null, command: "/limit-reset" });
  expect(resetNote(entry)).toBe("expires in 15d 0h");
});

test("a tight limit makes a held reset pressing, naming the limit", () => {
  const [entry] = heldResets({
    claude: { windows: [window("7d weekly", 7 * DAY, 0.5, 60), window("7d Opus", 7 * DAY, 0.5, 8)],
      limit_resets: [claudeReset(15 * DAY)] },
  }, now);
  expect(entry).toMatchObject({ urgent: "tight", tightLimit: "7d Opus" });
  expect(resetNote(entry)).toBe("7d Opus is tight · expires in 15d 0h");
});

test("a reset expiring within 3 days is use-it-or-lose-it", () => {
  const [entry] = heldResets({
    codex: { windows: [window("Weekly", 7 * DAY, 0.1, 95)],
      resets: { available: 1, items: [{ title: "Full reset", expires_at: at(2 * DAY) }] } },
  }, now);
  expect(entry.urgent).toBe("expiring");
  expect(resetNote(entry)).toBe("Use it or lose it · expires in 2d 0h");
});

test("a reset expiring before the weekly limit resets is in its last week", () => {
  const weekly = window("Weekly", 7 * DAY, 0.1, 95); // resets in about 6.3 days
  const [entry] = heldResets({
    codex: { windows: [weekly], resets: { available: 1, items: [{ title: "Full reset", expires_at: at(5 * DAY) }] } },
  }, now);
  expect(entry.urgent).toBe("lastWeek");
  // Without a weekly limit to compare with, the same reset isn't pressing.
  const [alone] = heldResets({
    codex: { windows: [], resets: { available: 1, items: [{ title: "Full reset", expires_at: at(5 * DAY) }] } },
  }, now);
  expect(alone.urgent).toBeNull();
});

test("a paused reset is listed but never pressing", () => {
  const [entry] = heldResets({
    claude: { windows: [window("7d Opus", 7 * DAY, 0.5, 5)], limit_resets: [claudeReset(DAY, { paused: true })] },
  }, now);
  expect(entry).toMatchObject({ usable: false, urgent: null, status: "Paused" });
  expect(resetNote(entry)).toBe("Paused · expires in 24h 0m");
});

test("pressing resets come first, then the soonest to expire; expired ones are dropped", () => {
  const held = heldResets({
    claude: { windows: [window("7d weekly", 7 * DAY, 0.2, 90)], limit_resets: [claudeReset(20 * DAY)] },
    codex: {
      windows: [window("Weekly", 7 * DAY, 0.2, 90)],
      resets: { available: 3, items: [
        { title: "Old", expires_at: at(-HOUR) },
        { title: "Soon", expires_at: at(DAY) },
        { title: "Later", expires_at: at(10 * DAY) },
      ] },
    },
  }, now);
  expect(held.map((entry) => entry.label)).toEqual(["Soon", "Later", "One full limit reset"]);
});

test("credits Codex counts but doesn't detail are held too", () => {
  const held = heldResets({ codex: { windows: [], resets: { available: 2, items: [] } } }, now);
  expect(held).toEqual([expect.objectContaining({ provider: "codex", label: "Reset credit", count: 2, msLeft: null })]);
});

test("a report without resets holds none", () => {
  expect(heldResets(undefined, now)).toEqual([]);
  expect(heldResets({ claude: { windows: [], limit_resets: [] }, codex: { windows: [], resets: { available: 0, items: [] } } }, now))
    .toEqual([]);
});

test("a provider's hover names only that provider: its limits, then its resets", () => {
  const report = {
    claude: { windows: [window("5h session", 5 * HOUR, 0.5, 62), window("7d weekly", 7 * DAY, 0.5, 38)],
      limit_resets: [claudeReset(15 * DAY)] },
    codex: { windows: [window("Weekly", 7 * DAY, 0.5, 5)],
      resets: { available: 2, items: [{ title: "Full reset", expires_at: at(6 * DAY) }, { title: "Full reset", expires_at: at(17 * DAY) }] } },
  };
  expect(providerDetail(report, "claude", "Claude", now)).toBe([
    "Claude",
    "5h session: 62% left · resets in 2h 30m",
    // 62% gone in half the week runs out 51.5h on, to the half hour.
    `7d weekly: 38% left · resets in 3d 12h · runs out ~${localTime(Date.parse("2026-11-26T13:00:00Z"), false, new Date(now))} at this pace`,
    "",
    "Resets you hold",
    "One full limit reset · expires in 15d 0h · run /limit-reset",
  ].join("\n"));
  const codex = providerDetail(report, "codex", "Codex", now);
  expect(codex).not.toContain("Claude");
  expect(codex.split("\n").filter((line) => line.startsWith("Full reset"))).toEqual([
    "Full reset · Weekly is tight · expires in 6d 0h",
    "Full reset · Weekly is tight · expires in 17d 0h",
  ]);
});

test("Antigravity's hover lists each group's limits, and a limit with no window shows no reset", () => {
  const report = { antigravity: { groups: [{ name: "Gemini models", buckets: [
    { label: "5h limit", remaining_percent: 64, resets_at: at(3 * HOUR) },
    { label: "Weekly limit", remaining_percent: 100, resets_at: "1970-01-01T00:00:00Z" },
  ] }] } };
  expect(providerDetail(report, "antigravity", "Antigravity", now)).toBe([
    "Antigravity",
    "Gemini models · 5h limit: 64% left · resets in 3h 0m",
    "Gemini models · Weekly limit: 100% left",
  ].join("\n"));
});

test("smart untapped advises waiting when 5h is high, weekly is low, and reset is soon (< 3d)", () => {
  const report = {
    claude: { windows: [
      { label: "5h session", used_percent: 10, resets_at: at(4 * HOUR) },
      { label: "7d weekly", used_percent: 82, resets_at: at(1.5 * DAY) },
    ] },
  };
  const [advice] = adviseUntapped([
    { provider: "Claude", label: "5h session", group: null, length: 5 * HOUR, remaining: 90, msLeft: 4 * HOUR, spare: 10 },
  ], report, now);
  expect(advice).toMatchObject({ provider: "Claude", kind: "wait", weeklyRemaining: 18 });
  expect(advice.weeklyMsLeft).toBe(1.5 * DAY);
});

test("smart untapped advises using 5h when both weekly and 5h have lots left", () => {
  const report = {
    claude: { windows: [
      { label: "5h session", used_percent: 10, resets_at: at(4 * HOUR) },
      { label: "7d weekly", used_percent: 20, resets_at: at(4 * DAY) },
    ] },
  };
  const [advice] = adviseUntapped([
    { provider: "Claude", label: "5h session", group: null, length: 5 * HOUR, remaining: 90, msLeft: 4 * HOUR, spare: 10 },
  ], report, now);
  expect(advice).toMatchObject({ provider: "Claude", kind: "use" });
});

test("smart untapped and heldResets advise looking towards a reset when weekly is low with 3-4 days left", () => {
  const report = {
    claude: {
      windows: [
        { label: "5h session", used_percent: 10, resets_at: at(4 * HOUR) },
        { label: "7d weekly", used_percent: 72, resets_at: at(3.5 * DAY) },
      ],
      limit_resets: [claudeReset(15 * DAY)],
    },
  };
  const [advice] = adviseUntapped([
    { provider: "Claude", label: "5h session", group: null, length: 5 * HOUR, remaining: 90, msLeft: 4 * HOUR, spare: 10 },
  ], report, now);
  expect(advice).toMatchObject({ provider: "Claude", kind: "reset", weeklyRemaining: 28 });

  const [held] = heldResets({
    claude: {
      windows: [
        { label: "5h session", used_percent: 10, resets_at: at(4 * HOUR) },
        { label: "7d weekly", used_percent: 70, resets_at: at(3.1 * DAY) },
      ],
      limit_resets: [claudeReset(15 * DAY)],
    },
  }, now);
  expect(held.urgent).toBe("lowWeekly");
  expect(resetNote(held)).toContain("Weekly is low · consider using a reset");
});

test("smart untapped ignores expired weekly windows so stale cached resets do not trigger reset advice", () => {
  const report = {
    claude: { windows: [
      { label: "5h session", used_percent: 10, resets_at: at(4 * HOUR) },
      { label: "7d weekly", used_percent: 90, resets_at: at(-60_000) },
    ] },
  };
  const [advice] = adviseUntapped([
    { provider: "Claude", label: "5h session", group: null, length: 5 * HOUR, remaining: 90, msLeft: 4 * HOUR, spare: 10 },
  ], report, now);
  expect(advice).toMatchObject({ provider: "Claude", kind: "use" });
});

test("providerSuggestion implements the three guiding rules across coding agents", () => {
  const report = {
    // Rule 1: 7D nearly all used up, < 2 days left, reset available -> save the reset
    claude: {
      windows: [
        { label: "5h session", used_percent: 20, resets_at: at(3 * HOUR) },
        { label: "7d weekly", used_percent: 85, resets_at: at(1.5 * DAY) },
      ],
      limit_resets: [claudeReset(15 * DAY)],
    },
    // On pace weekly, 2 resets available -> aggressively use
    codex: {
      windows: [
        { label: "5h session", used_percent: 18, resets_at: at(2 * HOUR) },
        { label: "Weekly", used_percent: 50, resets_at: at(3.5 * DAY) },
      ],
      resets: {
        available: 2,
        items: [
          { title: "Full reset", expires_at: at(5 * DAY) },
          { title: "Full reset", expires_at: at(10 * DAY) },
        ],
      },
    },
    // Rule 3: No resets available, separated between Gemini and non-Gemini models
    antigravity: {
      groups: [
        {
          name: "Gemini models",
          buckets: [
            { label: "5h limit", remaining_percent: 64, resets_at: at(3 * HOUR) },
            { label: "Weekly limit", remaining_percent: 30, resets_at: at(2.2 * DAY) },
          ],
        },
        {
          name: "Claude and GPT models",
          buckets: [
            { label: "5h limit", remaining_percent: 0, resets_at: at(0.5 * HOUR) },
            { label: "Weekly limit", remaining_percent: 50, resets_at: at(6.8 * DAY) },
          ],
        },
      ],
    },
  };

  expect(providerSuggestion(report, "claude", now)).toEqual({
    kind: "wait",
    level: "pace",
    text: "Save the reset: Wait for weekly reset in 36h 0m",
  });
  expect(providerSuggestion(report, "codex", now)).toEqual({
    kind: "reset",
    level: "untapped",
    text: "Aggressively use; you are on pace weekly but you have 2 resets available",
  });
  expect(providerSuggestion(report, "antigravity", now)).toEqual([
    {
      group: "Gemini models",
      kind: "pace",
      level: "pace",
      text: "On pace",
    },
    {
      group: "Claude and GPT models",
      kind: "pace",
      level: "tight",
      text: "Stay steady on weekly (50% left · resets in 6d 19h)",
    },
  ]);

  // Rule 2: 7D nearly all used up, > 3 days left, reset available -> use up remaining weekly, then use a reset
  const rule2Report = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 82, resets_at: at(3.5 * DAY) }],
      limit_resets: [claudeReset(15 * DAY)],
    },
  };
  expect(providerSuggestion(rule2Report, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use up remaining weekly (18% left), then use a reset",
  });

  // Rule 3 when weekly is low and no resets are held -> stay steady on weekly
  const rule3LowReport = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 82, resets_at: at(3.5 * DAY) }],
      limit_resets: [],
    },
  };
  expect(providerSuggestion(rule3LowReport, "claude", now)).toEqual({
    kind: "pace",
    level: "tight",
    text: "Stay steady on weekly (18% left · resets in 3d 12h)",
  });

  // Expiry override: when a reset expires before the weekly refresh, use it instead of saving it
  const expiringBeforeWeekly = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 100, resets_at: at(36 * HOUR) }],
      limit_resets: [claudeReset(12 * HOUR)],
    },
  };
  expect(providerSuggestion(expiringBeforeWeekly, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use a reset before it expires in 12h 0m",
  });

  // Limit-gated reset: needs_limit=true, usable_now=false, paused=false still counts toward planning
  const limitGatedReport = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 85, resets_at: at(4 * DAY) }],
      limit_resets: [claudeReset(15 * DAY, { needs_limit: true, usable_now: false, paused: false })],
    },
  };
  expect(providerSuggestion(limitGatedReport, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use up remaining weekly (15% left), then use a reset",
  });

  // Model-specific weekly limit: an exhausted 7d Opus window is the binding weekly limit
  const modelScopedReport = {
    claude: {
      windows: [
        { label: "7d weekly", used_percent: 20, resets_at: at(4 * DAY) },
        { label: "7d Opus", used_percent: 95, resets_at: at(1.5 * DAY) },
      ],
      limit_resets: [claudeReset(15 * DAY)],
    },
  };
  expect(providerSuggestion(modelScopedReport, "claude", now)).toEqual({
    kind: "wait",
    level: "pace",
    text: "Save the reset: Wait for 7d Opus reset in 36h 0m",
  });

  // Session exhaustion while weekly has room: wait for 5h refresh instead of recommending aggressive use
  const sessionExhaustedReport = {
    claude: {
      windows: [
        { label: "5h session", used_percent: 100, resets_at: at(0.5 * HOUR) },
        { label: "7d weekly", used_percent: 20, resets_at: at(5 * DAY) },
      ],
      limit_resets: [claudeReset(15 * DAY)],
    },
  };
  expect(providerSuggestion(sessionExhaustedReport, "claude", now)).toEqual({
    kind: "wait",
    level: "pace",
    text: "Save the reset: Wait for 5h refresh in 30m",
  });

  // Last-chance override: eligible limit-gated reset expiring < 2 days after weekly refresh
  const lastChanceReport = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 100, resets_at: at(36 * HOUR) }],
      limit_resets: [claudeReset(48 * HOUR, { needs_limit: true, usable_now: true })],
    },
  };
  expect(providerSuggestion(lastChanceReport, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Last chance: use a reset before weekly refreshes (expires in 2d 0h)",
  });

  // Earliest-expiry ordering: an earlier-expiring gated reset is picked ahead of a later-expiring urgent reset
  const earliestExpiryReport = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 85, resets_at: at(4 * DAY) }],
      limit_resets: [
        claudeReset(12 * HOUR, { id: "gated", needs_limit: true, usable_now: false }),
        claudeReset(3 * DAY, { id: "usable", needs_limit: false, usable_now: true }),
      ],
    },
  };
  expect(providerSuggestion(earliestExpiryReport, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use up remaining weekly (15% left), then use a reset (expires in 12h 0m)",
  });

  // Surplus-reset override: 2 resets expiring in 48h with only 1 weekly refresh (at 36h) before expiry
  const surplusResetsReport = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 100, resets_at: at(36 * HOUR) }],
      limit_resets: [
        claudeReset(48 * HOUR, { id: "r1" }),
        claudeReset(48 * HOUR, { id: "r2" }),
      ],
    },
  };
  expect(providerSuggestion(surplusResetsReport, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use a reset before it expires in 2d 0h",
  });

  // Low/Medium weekly usage with a reset expiring before the weekly refresh: flag the expiry deadline
  const lowWeeklyUsageExpiringReset = {
    claude: {
      windows: [{ label: "7d weekly", used_percent: 20, resets_at: at(4 * DAY) }],
      limit_resets: [claudeReset(12 * HOUR, { needs_limit: true, usable_now: false })],
    },
  };
  expect(providerSuggestion(lowWeeklyUsageExpiringReset, "claude", now)).toEqual({
    kind: "reset",
    level: "reset",
    text: "Use up remaining weekly (80% left), then use a reset (expires in 12h 0m)",
  });
});

test("the readout's session bar takes the 5h window's pace", async () => {
  const { sessionLight } = await import("../../herdr-app/mods/usage-monitor/pace.js");
  // Halfway through the 5h window with 90% left: the tick sits at 50%, well ahead of pace.
  const claude = sessionLight({ claude: { windows: [window("7d weekly", 7 * DAY, 0.5, 40),
    window("5h session", 5 * HOUR, 0.5, 90)] } }, "claude", 90, now);
  expect(claude).toMatchObject({ level: "untapped", timeLeft: 50 });
  // Antigravity's figure is its fullest 5h bucket, so its tick is that bucket's.
  const agy = sessionLight({ antigravity: { groups: [
    { buckets: [{ label: "5h limit", remaining_percent: 30, resets_at: at(4 * HOUR) }] },
    { buckets: [{ label: "5h limit", remaining_percent: 80, resets_at: at(1 * HOUR) }] },
  ] } }, "antigravity", 80, now);
  expect(agy.timeLeft).toBeCloseTo(20);
  expect(sessionLight({}, "cursor", 50, now)).toEqual({ level: null });
});

test("a window with nothing used yet is untapped from its start", async () => {
  const { light } = await import("../../herdr-app/mods/usage-monitor/pace.js");
  const length = 5 * HOUR;
  // Minutes in, still 100% left: under 20 points ahead, but none of it is used.
  expect(light({ remaining: 100, resetsAt: at(length * 0.95), length, now }))
    .toMatchObject({ level: "untapped", unused: true });
  // An hour or more in, it's 20+ points ahead anyway, and the spare is worth quoting.
  const later = light({ remaining: 100, resetsAt: at(length * 0.7), length, now });
  expect(later.level).toBe("untapped");
  expect(later.unused).toBeUndefined();
  // Any use at all goes back to the pace rule.
  expect(light({ remaining: 99, resetsAt: at(length * 0.95), length, now }).level).toBe("pace");
});
