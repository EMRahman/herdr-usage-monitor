import { describe, expect, test } from "bun:test";
import { bar, graphLines, textReport } from "../../herdr-app/mods/usage-monitor/text-report.js";
import { NAMES, skillFiles } from "../../herdr-app/skills/build.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const now = Date.parse("2026-11-26T22:52:00Z");
const at = (ms: number) => new Date(now + ms).toISOString();

const REPORT = {
  timestamp: now,
  read_at: { claude: now - 60_000, codex: now - 60_000 },
  claude: {
    account: "me@example.com",
    plan: "pro",
    windows: [
      { label: "5h session", used_percent: 48, resets_at: at(3 * HOUR) },
      { label: "7d weekly", used_percent: 79, resets_at: at(3 * DAY) },
    ],
    limit_resets: [{ id: "full", label: "One full limit reset", left: 1, total: 1, expires_at: at(10 * DAY),
      usable_now: true, paused: false, needs_limit: false }],
  },
  codex: {
    account: "me@example.com",
    plan: "plus",
    windows: [{ label: "5h session", used_percent: 9, resets_at: at(4 * HOUR) }],
  },
  others: [],
};

const CHART = {
  provider: "claude", label: "5h session", length: 5 * HOUR,
  start: now - 2 * HOUR, end: now + 3 * HOUR, left: 52, reset: at(3 * HOUR),
  runs: [[now - 2 * HOUR, now - HOUR, 100], [now - HOUR, now, 52]] as Array<[number, number, number]>,
};

describe("text report", () => {
  test("bars fill to the share left", () => {
    expect(bar(50, 10)).toBe("[#####-----]");
    expect(bar(0, 4)).toBe("[----]");
    expect(bar(100, 4)).toBe("[####]");
  });

  test("lists each provider's limits, resets and lights within the width", () => {
    const out = textReport({ report: REPORT, now, width: 40, graph: false });
    expect(out).toContain("Claude (pro)");
    expect(out).toContain("5h session · on pace");
    expect(out).toContain("7d weekly · tight");
    expect(out).toContain("One full limit reset");
    expect(out).toContain("Codex (plus)");
    expect(out).not.toContain("Burndown");
    for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(40);
  });

  test("says when a limit runs out, at a recent burst or its average pace", () => {
    const burning = { ...REPORT, claude: { ...REPORT.claude, windows: [
      { ...REPORT.claude.windows[0], burn: { perHour: 18, runsOutAt: now + 2 * HOUR } },
      REPORT.claude.windows[1],
    ] } };
    const out = textReport({ report: burning, now, width: 60, graph: false });
    expect(out).toMatch(/! runs out ~.* at the recent 18%\/h/);
    // Claude's weekly: 79% gone in four days of seven runs out before the reset.
    expect(out).toMatch(/! runs out ~.* at this pace/);
  });

  test("keeps one provider", () => {
    const out = textReport({ report: REPORT, now, provider: "codex", graph: false });
    expect(out).toContain("Codex");
    expect(out).not.toContain("Claude");
  });

  test("draws an ASCII burndown with the allowance, the even pace and now", () => {
    const lines = graphLines(CHART, 40, now);
    expect(lines[0]).toBe("Claude · 5h session: 52% left · on pace");
    const plot = lines.slice(1, 6);
    expect(plot[0].startsWith("100|#")).toBe(true);
    expect(plot.join("")).toContain(".");
    expect(plot[4].startsWith("  0|")).toBe(true);
    // Nothing is filled after now.
    const nowCol = lines[6].indexOf("^");
    expect(nowCol).toBeGreaterThan(4);
    for (const row of plot) expect(row.slice(nowCol + 1)).not.toContain("#");
    for (const line of lines) expect(line.length).toBeLessThanOrEqual(40);
  });

  test("judges each account of a provider by its own readings", () => {
    const account = (name: string, used: number) => ({
      id: "cursor", account: name, plan: null, problem: null,
      windows: [{ kind: "session", scope: null, used_percent: used, resets_at: at(2 * HOUR) }],
    });
    const out = textReport({ report: { ...REPORT, others: [account("a@x", 99), account("b@x", 1)] }, now, graph: false,
      provider: "cursor", width: 60 });
    expect(out).toContain("Cursor · a@x");
    expect(out).toContain("Cursor · b@x");
    const [first, second] = out.split("\nCursor").slice(1);
    expect(first).toContain("1%");
    expect(second).toContain("99%");
    const advice = (part: string) => part.split("\n").find((line) => line.trim().startsWith(">"));
    expect(advice(first)).not.toBe(advice(second));
  });

  test("wraps long limit headings and account names to the narrowest width", () => {
    const report = { ...REPORT, others: [
      { id: "cursor", account: "someone.with.a.long.address@example.com", plan: null, problem: null,
        windows: [{ kind: "month", scope: "Cursor models", used_percent: 10, resets_at: at(20 * DAY) }] },
      { id: "cursor", account: "b@x", plan: null, problem: null,
        windows: [{ kind: "month", scope: "Cursor models", used_percent: 10, resets_at: at(20 * DAY) }] },
    ] };
    const out = textReport({ report, now, width: 28, graph: false, provider: "cursor" });
    expect(out).toContain("month · Cursor models");
    for (const line of out.split("\n")) expect(line.length).toBeLessThanOrEqual(28);
  });

  test("names the account on a chart when a provider has several", () => {
    const lines = graphLines({ ...CHART, provider: "cursor", accountLabel: "b@x" }, 60, now);
    expect(lines[0]).toStartWith("Cursor · b@x · 5h session");
  });

  test("names the account only when a provider has several", () => {
    expect(textReport({ report: REPORT, now, graph: false })).not.toContain("me@example.com");
  });

  test("fits a weekly graph's ends within the narrowest width, across a new year", () => {
    const newYear = Date.parse("2027-01-02T22:52:00Z");
    const weekly = { ...CHART, label: "7d weekly", length: 7 * DAY, start: newYear - 4 * DAY, end: newYear + 3 * DAY,
      reset: new Date(newYear + 3 * DAY).toISOString(), runs: [[newYear - 4 * DAY, newYear, 40]] as Array<[number, number, number]> };
    for (const width of [28, 40]) {
      const lines = graphLines(weekly, width, newYear);
      for (const line of lines) expect(line.length).toBeLessThanOrEqual(width);
      expect(lines.at(-1)).toMatch(/Dec \d+ +Jan \d+$/);
    }
  });

  test("adds graphs after the status and survives no readings", () => {
    const out = textReport({ report: REPORT, burndowns: [CHART], now });
    for (const line of textReport({ report: REPORT, burndowns: [CHART], now, width: 28 }).split("\n")) {
      expect(line.length).toBeLessThanOrEqual(28);
    }
    expect(out).toContain("Burndown");
    expect(out.indexOf("Burndown")).toBeGreaterThan(out.indexOf("Codex (plus)"));
    expect(textReport({ report: null, now })).toContain("No allowance readings yet");
  });
});

describe("skill files", () => {
  const template = `---\nname: usage-monitor\ndescription: "Show allowances."\n---\n\nRun {{cli}} --text\n`;

  test("writes /usage-monitor and a typed-only /um alias with the command filled in", () => {
    const files = skillFiles(template, "/bin/bun /mods/usage-monitor/bridge.js", "claude");
    expect(Object.keys(files)).toEqual(NAMES.map((name) => `${name}/SKILL.md`));
    expect(files["usage-monitor/SKILL.md"]).toContain("Run /bin/bun /mods/usage-monitor/bridge.js --text");
    expect(files["usage-monitor/SKILL.md"]).not.toContain("disable-model-invocation");
    expect(files["um/SKILL.md"]).toContain("name: um");
    expect(files["um/SKILL.md"]).toContain("disable-model-invocation: true");
  });

  test("keeps Codex's alias from running on its own", () => {
    const files = skillFiles(template, "bun bridge.js", "codex");
    expect(files["um/agents/openai.yaml"]).toContain("allow_implicit_invocation: false");
  });
});
