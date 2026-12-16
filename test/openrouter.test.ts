// OpenRouter's free-model allowance (read with Pi's key) and Pi's session logs in History.
import { Database } from "bun:sqlite";
import { describe, expect, mock, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FullReport, GenericProvider } from "../src/fetcher.ts";
import { burndowns } from "../src/history/burndown.ts";
import { readPrompts, routeActivity, syncModelUsage } from "../src/history/model-usage.ts";
import { compact, nvidiaProvider, nvidiaRoutes, openRouterKey, openRouterProvider } from "../src/providers.ts";
import { summaryParts } from "../src/usage-summary.ts";
import { textReport } from "../herdr-app/mods/usage-monitor/text-report.js";

function element(): Record<string, unknown> {
  const node: Record<string, unknown> = {};
  return new Proxy(node, { get: (_target, _key, receiver) => () => receiver });
}
mock.module("gpui-kit", () => ({
  div: element, svg: element,
  PathBuilder: { stroke: () => element(), fill: () => element() },
  Background: { solid: () => ({ opacity: () => ({}) }) },
}));
mock.module("gpui-base", () => ({
  h_flex: element, v_flex: element,
  Button: { new: () => element() }, HoverCard: { new: () => element() }, Popover: { new: () => element() },
}));
const { chartActivity } = await import("../herdr-app/mods/usage-monitor/burndown.js");
const { focusedProvider, panelWindows } = await import("../herdr-app/mods/usage-monitor/panel.js");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-16T09:50:00Z");
const MIDNIGHT = "2026-12-17T00:00:00.000Z";

const keyBody = (data: Record<string, unknown>) => ({
  data: { limit: null, limit_remaining: null, limit_reset: null, usage_monthly: 0, ...data },
});

describe("openRouterProvider", () => {
  test("reads the free requests for the UTC day, and the 1,000 a day that $10 of credits brings", () => {
    const provider = openRouterProvider(keyBody({ free_model_daily_requests: { used: 14, limit: 1000, remaining: 986 } }), NOW);
    expect(provider).toEqual({
      id: "openrouter", account: "", plan: "1,000 free requests/day",
      windows: [{ kind: "day", scope: "free models", used_percent: 1.4, resets_at: MIDNIGHT }],
      credits: null, problem: null,
    });
  });

  test("says what buying credits would bring on the 50-a-day tier", () => {
    const provider = openRouterProvider(keyBody({ free_model_daily_requests: { used: 40, limit: 50, remaining: 10 } }), NOW);
    expect(provider?.plan).toBe("50 free requests/day (1,000 after $10 of credits)");
    expect(provider?.windows[0]?.used_percent).toBe(80);
  });

  test("shows a key's spend limit as credits, never below nothing left", () => {
    const provider = openRouterProvider(keyBody({
      free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 }, limit: 0.01, limit_remaining: -0.18,
    }), NOW);
    expect(provider?.credits).toEqual({ label: "Key spend limit", balance: "$0.00 of $0.01 left", used_percent: 100 });
    const monthly = openRouterProvider(keyBody({
      free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 }, limit: 20, limit_remaining: 15, limit_reset: "monthly",
    }), NOW);
    expect(monthly?.credits).toEqual({ label: "Key spend limit (monthly)", balance: "$15.00 of $20.00 left", used_percent: 25 });
  });

  test("shows this month's paid use when the key has no spend limit", () => {
    const provider = openRouterProvider(keyBody({
      free_model_daily_requests: { used: 0, limit: 1000, remaining: 1000 }, usage_monthly: 0.19037412,
    }), NOW);
    expect(provider?.credits).toEqual({ label: "Paid usage this month", balance: "$0.19", used_percent: null });
  });

  test("leaves out a reply without the free-model count", () => {
    expect(openRouterProvider(keyBody({}), NOW)).toBeNull();
    expect(openRouterProvider({ error: { code: 500 } }, NOW)).toBeNull();
  });
});

describe("openRouterKey", () => {
  const home = () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-home-"));
    mkdirSync(join(dir, ".pi", "agent"), { recursive: true });
    return dir;
  };
  const save = (dir: string, entry: unknown) =>
    writeFileSync(join(dir, ".pi", "agent", "auth.json"), JSON.stringify({ openrouter: entry }));

  test("reads Pi's saved key, then $OPENROUTER_API_KEY", () => {
    const dir = home();
    try {
      expect(openRouterKey({}, dir)).toBeNull();
      expect(openRouterKey({ OPENROUTER_API_KEY: "sk-or-env" }, dir)).toBe("sk-or-env");
      save(dir, { type: "api_key", key: "sk-or-saved" });
      expect(openRouterKey({ OPENROUTER_API_KEY: "sk-or-env" }, dir)).toBe("sk-or-saved");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("looks up a key Pi names by variable, and never runs a key command", () => {
    const dir = home();
    try {
      save(dir, { type: "api_key", key: "MY_ROUTER_KEY" });
      expect(openRouterKey({ MY_ROUTER_KEY: "sk-or-named" }, dir)).toBe("sk-or-named");
      save(dir, { type: "api_key", key: "$MY_ROUTER_KEY" });
      expect(openRouterKey({ MY_ROUTER_KEY: "sk-or-named" }, dir)).toBe("sk-or-named");
      save(dir, { type: "api_key", key: "!op read op://vault/openrouter" });
      expect(openRouterKey({}, dir)).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("follows PI_CODING_AGENT_DIR", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agent-"));
    try {
      writeFileSync(join(dir, "auth.json"), JSON.stringify({ openrouter: { type: "api_key", key: "sk-or-moved" } }));
      expect(openRouterKey({ PI_CODING_AGENT_DIR: dir }, "/nowhere")).toBe("sk-or-moved");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

const openrouter = (used: number): GenericProvider =>
  openRouterProvider(keyBody({ free_model_daily_requests: { used, limit: 1000, remaining: 1000 - used } }), NOW)!;

const report = (others: GenericProvider[], withClaude = true): FullReport => ({
  timestamp: NOW,
  claude: withClaude
    ? { account: "me", plan: "max", windows: [{ label: "5h session", used_percent: 40, resets_at: null }] }
    : null,
  others,
  read_at: { claude: NOW, openrouter: NOW },
});

describe("the sidebar readout", () => {
  test("adds OpenRouter beside the 5h rows only on a day its free requests are used", () => {
    expect(summaryParts(report([openrouter(0)])).map((p) => p.id)).toEqual(["claude"]);
    expect(summaryParts(report([openrouter(140)]))).toEqual([
      { id: "claude", name: "Claude", remaining: 60 },
      { id: "openrouter", name: "OpenRouter", remaining: 86, span: "day" },
    ]);
  });

  test("shows OpenRouter when it's the only provider, used or not", () => {
    expect(summaryParts(report([openrouter(0)], false))).toEqual([
      { id: "openrouter", name: "OpenRouter", remaining: 100, span: "day" },
    ]);
  });
});

describe("charts and the panel", () => {
  const entry = (t: number, p: string, w: string, left: number) => ({
    t, s: [{ p, g: "free models", w, left, reset: MIDNIGHT }],
  });

  test("charts OpenRouter's day, and no other provider's", () => {
    const charts = burndowns([
      entry(NOW - 2 * HOUR, "openrouter", "day", 99), entry(NOW - HOUR, "openrouter", "day", 97),
      entry(NOW - HOUR, "copilot", "day", 50),
    ], NOW);
    expect(charts.map((c) => [c.provider, c.length, c.left])).toEqual([["openrouter", DAY, 97]]);
    expect(charts[0]!.start).toBe(Date.parse(MIDNIGHT) - DAY);
    expect(panelWindows({ burndowns: charts }, "openrouter")).toEqual([charts[0]]);
  });

  test("follows a focused Pi terminal to OpenRouter, with Pi's free-model requests under its chart", () => {
    const terminals = [{ address: "t1", report: { app: "pi" } }];
    expect(focusedProvider({ terminal: "t1" }, terminals)).toBe("openrouter");
    const usage = [
      { provider: "pi", at: NOW, model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", effort: "medium" },
      { provider: "pi", at: NOW, model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b", effort: "medium" },
      { provider: "pi", at: NOW, model: "nvidia-nim/nvidia/nemotron-3-ultra-550b-a55b", effort: "medium" },
      { provider: "claude", at: NOW, model: "claude-opus-5-5", effort: null },
    ];
    expect(chartActivity(usage, "openrouter").map((e: { model: string }) => e.model))
      .toEqual(["openrouter/nvidia/nemotron-3-ultra-550b-a55b:free"]);
    expect(chartActivity(usage, "claude")).toHaveLength(1);
  });
});

describe("/um", () => {
  test("takes pi for OpenRouter and lists the key's spend limit", () => {
    const provider = openRouterProvider(keyBody({
      free_model_daily_requests: { used: 14, limit: 1000, remaining: 986 }, limit: 0.01, limit_remaining: 0,
    }), NOW)!;
    const out = textReport({ report: report([provider]), now: NOW, graph: false, provider: "pi" });
    expect(out).toContain("OpenRouter (1,000 free requests/day)");
    expect(out).toContain("Key spend limit: $0.00 of $0.01 left");
    expect(out).not.toContain("Claude");
  });
});

describe("Pi's session logs", () => {
  test("records each reply's model, thinking level and tokens, and resolves its prompt", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-sessions-"));
    try {
      const dir = join(root, "--Users-me-project--");
      mkdirSync(dir);
      const start = Date.now() - 60_000;
      const at = (s: number) => new Date(start + s * 1_000).toISOString();
      const reply = (s: number, id: string, model: string, usage: Record<string, number>, extra: object = {}) => JSON.stringify({
        type: "message", id, parentId: null, timestamp: at(s),
        message: { role: "assistant", content: [], provider: "openrouter", model, thinkingLevel: "medium",
          usage: { cacheWrite: 0, reasoning: 0, totalTokens: 0, cost: { total: 0 }, ...usage }, ...extra },
      });
      const none = { input: 0, output: 0, cacheRead: 0 };
      writeFileSync(join(dir, "2026-12-16T09-00-00-000Z_session.jsonl"), [
        JSON.stringify({ type: "session", version: 3, id: "s1", timestamp: at(0), cwd: "/Users/me/project" }),
        JSON.stringify({ type: "model_change", id: "m1", timestamp: at(0), provider: "openrouter", modelId: "x" }),
        JSON.stringify({ type: "message", id: "u1", timestamp: at(1),
          message: { role: "user", content: [{ type: "text", text: "Fix the failing test" }] } }),
        reply(2, "a1", "nvidia/nemotron-3-ultra-550b-a55b:free", { input: 3067, output: 118, cacheRead: 4384, reasoning: 56 }),
        JSON.stringify({ type: "message", id: "t1", timestamp: at(3),
          message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "ok" }] } }),
        reply(4, "a2", "~z-ai/glm-latest:free", none, { stopReason: "error", errorMessage: "A Timeout Occurred" }),
        reply(5, "a3", "nvidia/nemotron-3-ultra-550b-a55b", { input: 900, output: 20, cacheRead: 100 }, { provider: "nvidia-nim" }),
        reply(6, "a4", "nvidia/nemotron-3-ultra-550b-a55b", none, { provider: "nvidia-nim", stopReason: "error",
          errorMessage: '429 {"status":429,"title":"Too Many Requests","detail":"maximum messages exceeded"}' }),
        "",
      ].join("\n"));
      const file = join(root, "history.sqlite");
      const roots = [{ provider: "pi" as const, path: root }];
      await syncModelUsage(file, roots);

      const db = new Database(file, { readonly: true });
      const rows = db.query(`SELECT provider, model, effort, model_provider, source_kind, input_tokens, output_tokens,
        cache_read_tokens, reasoning_tokens FROM model_usage ORDER BY observed_at`).all();
      db.close();
      const empty = { input_tokens: null, output_tokens: null, cache_read_tokens: null, reasoning_tokens: null };
      // Models are named after their route, as Pi names them.
      expect(rows).toEqual([
        { provider: "pi", model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", effort: "medium", model_provider: "openrouter",
          source_kind: "usage", input_tokens: 3067, output_tokens: 118, cache_read_tokens: 4384, reasoning_tokens: 56 },
        // A failed request is activity with no usage; a 429 is a rate-limited one.
        { provider: "pi", model: "openrouter/z-ai/glm-latest:free", effort: "medium", model_provider: "openrouter",
          source_kind: "turn", ...empty },
        { provider: "pi", model: "nvidia-nim/nvidia/nemotron-3-ultra-550b-a55b", effort: "medium", model_provider: "nvidia-nim",
          source_kind: "usage", input_tokens: 900, output_tokens: 20, cache_read_tokens: 100, reasoning_tokens: 0 },
        { provider: "pi", model: "nvidia-nim/nvidia/nemotron-3-ultra-550b-a55b", effort: "medium", model_provider: "nvidia-nim",
          source_kind: "rate-limited", ...empty },
      ]);
      expect(routeActivity("pi", ["nvidia", "nvidia-nim"], start, file)).toEqual({
        requests: 2, rateLimited: 1, busiestMinute: 2, input: 900, output: 20, cacheRead: 100,
      });
      expect(routeActivity("pi", ["nvidia"], start, file)).toBeNull();

      const prompts = await readPrompts({ from: start, to: Date.now(), mode: "usage", provider: "pi" }, file, roots);
      expect(prompts.prompts).toEqual([{
        provider: "pi", at: start + 1_000, preview: "Fix the failing test", tokens: 3067 + 118 + 4384 + 900 + 20 + 100,
        models: [
          { model: "nvidia-nim/nvidia/nemotron-3-ultra-550b-a55b", effort: "medium" },
          { model: "openrouter/nvidia/nemotron-3-ultra-550b-a55b:free", effort: "medium" },
        ],
      }]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("NVIDIA NIM", () => {
  const activity = (over: object = {}) => ({
    requests: 52, rateLimited: 0, busiestMinute: 31, input: 456_099, output: 10_978, cacheRead: 6_694_368, ...over,
  });

  test("finds Pi's routes to NVIDIA's API, built in or in models.json", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agent-"));
    try {
      writeFileSync(join(dir, "models.json"), JSON.stringify({ providers: {
        "my-nim": { baseUrl: "https://integrate.api.nvidia.com/v1" },
        elsewhere: { baseUrl: "https://nvidia.com.example.org/v1" },
        broken: { baseUrl: "not a url" },
      } }));
      expect(nvidiaRoutes({ PI_CODING_AGENT_DIR: dir })).toEqual(["nvidia", "nvidia-nim", "my-nim"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("shows today's requests, with no quota to count down, once Pi has used it in a week", () => {
    expect(nvidiaProvider(null, null)).toBeNull();
    expect(nvidiaProvider(activity({ rateLimited: 2 }), activity({ rateLimited: 3 }))).toEqual({
      id: "nvidia", account: "", plan: "Free, no daily cap", windows: [], problem: null,
      notes: [
        { label: "Limit", value: "requests per minute (not published)" },
        { label: "Today", value: "52 requests · 456K in · 11K out" },
        { label: "Cached input today", value: "6.7M" },
        { label: "Busiest minute today", value: "31 requests" },
        { label: "Rate-limited today", value: "2 times" },
        { label: "Rate-limited in 7 days", value: "3 times" },
      ],
    });
    expect(nvidiaProvider(null, activity())?.notes?.[1]).toEqual({ label: "Today", value: "no requests yet" });
  });

  test("counts compactly", () => {
    expect([0, 999, 1_000, 10_978, 456_099, 6_694_368, 2_500_000_000].map(compact))
      .toEqual(["0", "999", "1K", "11K", "456K", "6.7M", "2.5B"]);
  });

  test("/um nim lists the figures, and the sidebar leaves it out", () => {
    const nim = nvidiaProvider(activity(), activity())!;
    const out = textReport({ report: report([nim]), now: NOW, graph: false, provider: "nim" });
    expect(out).toContain("NVIDIA NIM (Free, no daily cap)");
    expect(out).toContain("Busiest minute today: 31 requests");
    expect(out).not.toContain("No limits reported");
    expect(summaryParts(report([nim])).map((p) => p.id)).toEqual(["claude"]);
    expect(summaryParts(report([nim], false))).toEqual([]);
  });
});
