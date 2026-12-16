// Usage Monitor as plain text, for agents: what /um (the usage-monitor skill) prints, so the
// allowances can be read anywhere an agent's output can, such as Herdr on a phone. Narrow by
// default, pure ASCII inside the graphs, so it survives small screens and any monospace font.
//
// Pure: no Herdr imports, so `bun test` runs it. The bridge (usage-json.ts --text) feeds it.

import { windowsContract } from "./contract.js";
import { LIGHT_LABEL, WINDOW_NAMES, heldResets, light, outlook, providerSuggestion, resetNote } from "./pace.js";
import { duration, localTime, sampleStatus } from "./time.js";

export const DEFAULT_WIDTH = 40;
const MIN_WIDTH = 28;
const MAX_WIDTH = 120;
// Graph rows between 100% and 0%, both included.
const GRAPH_ROWS = 5;
const GUTTER = 4; // "100|"

const NAMES = { claude: "Claude", codex: "Codex", antigravity: "Antigravity", cursor: "Cursor",
  copilot: "GitHub Copilot", grok: "Grok", opencode: "OpenCode", openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM" };
const LIGHT_WORD = { untapped: "untapped", "on-pace": "on pace", tight: "tight" };

const ORDER = ["claude", "codex", "antigravity"];
// Antigravity's "Five Hour Limit Remaining" says more than a phone line has room for.
// A limit read through report.others is named by its kind ("day"), so it gets its word ("Daily").
const shortLabel = (label) => WINDOW_NAMES[label] ?? String(label).replace(/\s+limit remaining$/i, "");
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "3:56 PM". */
const clock = (t) => {
  const d = new Date(t);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
};
/** "Nov 23". */
const day = (t) => `${MONTHS[new Date(t).getMonth()]} ${new Date(t).getDate()}`;
const providerName = (id) => NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

/** A text bar: "[######----]" with `cells` cells inside, filled to pct. */
export function bar(pct, cells) {
  const filled = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells)));
  return `[${"#".repeat(filled)}${"-".repeat(cells - filled)}]`;
}

function clampWidth(width) {
  const n = Math.round(Number(width));
  return Number.isFinite(n) ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n)) : DEFAULT_WIDTH;
}

/** Words wrapped to `width`, each line after the first indented by `indent`. */
function wrap(text, width, indent = "") {
  const lines = [];
  let line = "";
  // A word longer than a line (a long account name, say) is split across lines.
  const room = Math.max(1, width - indent.length);
  const words = String(text).split(/\s+/).filter(Boolean)
    .flatMap((word) => word.match(new RegExp(`.{1,${room}}`, "g")) ?? []);
  for (const word of words) {
    const prefix = lines.length ? indent : "";
    if (line && prefix.length + line.length + 1 + word.length > width) {
      lines.push(prefix + line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push((lines.length ? indent : "") + line);
  return lines;
}

function resetText(resetsAt, now) {
  const at = Date.parse(resetsAt ?? "");
  if (!(at > 0)) return "";
  const ms = at - now;
  return ms > 0 ? `resets in ${duration(ms)} · ${localTime(at, false, new Date(now))}` : "reset due";
}

/** One limit: its name and light, then its bar and % left, then when it resets and where it's
 *  heading ("runs out ~3:40 PM at the recent 9%/h", "≈50% unused at this pace"). */
function windowLines(w, width, now) {
  const lightWord = LIGHT_WORD[w.light];
  const pct = `${Math.round(w.leftPct)}%`.padStart(4);
  const head = `${shortLabel(w.label)}${lightWord ? ` · ${lightWord}` : ""}`;
  const lines = wrap(head, width - 2, "    ").map((l, i) => (i ? l : `  ${l}`));
  lines.push(`  ${bar(w.leftPct, Math.max(6, width - 2 - 2 - 5))} ${pct}`);
  const reset = resetText(w.resetsAt, now);
  if (reset) lines.push(...wrap(reset, width - 4, "    ").map((l, i) => (i ? l : `    ${l}`)));
  const lit = light({ remaining: w.leftPct, resetsAt: w.resetsAt, length: w.lengthMs, now });
  const ahead = outlook(lit, w.burn, w.lengthMs, (t) => localTime(t, false, new Date(now)), now);
  if (ahead) {
    const text = `${ahead.warn ? "! " : ""}${ahead.text.charAt(0).toLowerCase()}${ahead.text.slice(1)}`;
    lines.push(...wrap(text, width - 4, "    ").map((l, i) => (i ? l : `    ${l}`)));
  }
  return lines;
}

function suggestionLines(report, provider, group, width) {
  const suggestion = providerSuggestion(report, provider);
  const picked = Array.isArray(suggestion)
    ? suggestion.find((s) => s.group === group) ?? null
    : group ? null : suggestion;
  if (!picked?.text) return [];
  return wrap(`> ${picked.text}`, width - 2, "    ").map((l, i) => (i ? l : `  ${l}`));
}

/** The report with only `account`'s entry for a provider listed in report.others. */
function forAccount(report, provider, account) {
  const others = report.others ?? [];
  if (!others.some((p) => p.id === provider)) return report;
  return { ...report, others: others.filter((p) => p.id !== provider || (p.account || null) === account) };
}

/** Every provider's limits, resets you hold, and suggestion, as lines of at most `width`. */
export function statusLines(report, now, width) {
  const contract = windowsContract(report, now);
  const lines = [];
  const seenResets = new Set();
  // Providers reporting more than one account name the account in each heading.
  const accounts = new Map();
  for (const pool of contract.pools) {
    if (!accounts.has(pool.provider)) accounts.set(pool.provider, new Set());
    accounts.get(pool.provider).add(pool.account);
  }
  for (const pool of contract.pools) {
    const base = pool.provider;
    // A provider can report several accounts (in report.others): judge each by its own readings.
    const own = forAccount(report, base, pool.account);
    const account = accounts.get(base).size > 1 ? pool.account || "Another account" : null;
    const title = [providerName(base), pool.name, account].filter(Boolean).join(" · ");
    const plan = pool.plan ? ` (${pool.plan})` : "";
    lines.push("", ...wrap(`${title}${plan}`, width, "  "));
    const other = (own.others ?? []).find((p) => p.id === base);
    if (!pool.windows.length && !other?.notes?.length) {
      const problem = other?.problem;
      lines.push(`  ${problem === "expired" ? "Sign-in expired" : problem ?? "No limits reported"}`);
    }
    for (const w of pool.windows) lines.push(...windowLines(w, width, now));
    // Credits a provider in report.others reports beside its limits (a key's spend limit, say).
    const credits = other?.credits;
    if (credits?.balance) lines.push(...wrap(`${credits.label || "Credits"}: ${credits.balance}`, width - 2, "    ").map((l, i) => (i ? l : `  ${l}`)));
    for (const note of other?.notes ?? []) lines.push(...wrap(`${note.label}: ${note.value}`, width - 2, "    ").map((l, i) => (i ? l : `  ${l}`)));
    // Antigravity's model groups share one account and its resets: list them once.
    const resetKey = `${base}\u0000${pool.account ?? ""}`;
    if (!seenResets.has(resetKey)) {
      seenResets.add(resetKey);
      for (const entry of heldResets(own, now).filter((e) => e.provider === base)) {
        const label = entry.count > 1 ? `${entry.label} (${entry.count})` : entry.label;
        const note = resetNote(entry);
        lines.push(...wrap(`↻ ${label}${note ? ` · ${note}` : ""}`, width - 2, "    ").map((l, i) => (i ? l : `  ${l}`)));
      }
    }
    lines.push(...suggestionLines(own, base, pool.name ?? null, width));
  }
  return lines;
}

/** The value of a burndown's step line at time t, or null where there's no reading. */
function valueAt(runs, t) {
  for (const [from, to, left] of runs) {
    if (t >= from && t <= to) return left;
  }
  return null;
}

/**
 * One burndown as an ASCII chart: `#` fills the % left over time, `.` marks an even pace from
 * 100% at the window's start to 0% at its reset, and the area after now stays empty but for
 * the pace line.
 */
export function graphLines(chart, width, now) {
  const cols = Math.max(10, width - GUTTER);
  const span = chart.end - chart.start;
  const lightInfo = light({ remaining: chart.left, resetsAt: chart.reset, length: chart.length, now });
  const lightWord = LIGHT_LABEL[lightInfo.level]?.toLowerCase();
  const name = [providerName(chart.provider), chart.group, chart.accountLabel, shortLabel(chart.label)].filter(Boolean).join(" · ");
  const head = `${name}: ${Math.round(chart.left)}% left${lightWord ? ` · ${lightWord}` : ""}`;
  const lines = wrap(head, width, "  ");

  const values = [];
  const pace = [];
  for (let c = 0; c < cols; c++) {
    const t = chart.start + ((c + 0.5) / cols) * span;
    values.push(t > now ? null : valueAt(chart.runs, t));
    pace.push(100 * (1 - (t - chart.start) / span));
  }
  for (let r = 0; r < GRAPH_ROWS; r++) {
    const level = 100 - (r * 100) / (GRAPH_ROWS - 1);
    const half = 50 / (GRAPH_ROWS - 1);
    const label = r === 0 ? "100" : r === GRAPH_ROWS - 1 ? "0" : level === 50 ? "50" : "";
    let row = "";
    for (let c = 0; c < cols; c++) {
      const v = values[c];
      if (v !== null && v >= level - half && (r < GRAPH_ROWS - 1 || v > 0)) row += "#";
      else if (Math.abs(pace[c] - level) < half) row += ".";
      else row += " ";
    }
    lines.push(`${label.padStart(GUTTER - 1)}|${row.replace(/\s+$/, "")}`);
  }
  const nowCol = Math.round(((now - chart.start) / span) * cols);
  const axis = Array.from({ length: cols }, (_, c) => (c === nowCol ? "^" : "-")).join("");
  lines.push(`${" ".repeat(GUTTER - 1)}+${axis}`);
  // Short ends so both fit under the axis: the clock for a window under a day, else the date.
  const end = (t) => (chart.length < DAY ? clock(t) : day(t));
  const from = end(chart.start);
  const to = end(chart.end);
  const room = cols + 1;
  const ends = from.length + 1 + to.length <= room
    ? `${from}${" ".repeat(room - from.length - to.length)}${to}`
    : to.padStart(room).slice(-room);
  lines.push(`${" ".repeat(GUTTER - 1)}${ends}`);
  return lines;
}

/**
 * The whole report as text: a header with the sample age, each provider's limits, then a
 * burndown graph per 5-hour and weekly limit unless `graph` is false. `provider` keeps one
 * provider ("claude", "codex", "antigravity", or another's id).
 */
const rank = (id) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);

export function textReport({ report, burndowns = [], now = Date.now(), width = DEFAULT_WIDTH, graph = true, provider } = {}) {
  const w = clampWidth(width);
  if (!report) return "Usage Monitor\n\nNo allowance readings yet. Open Herdr with Usage Monitor installed, or sign in to a supported CLI, then try again.";
  // Aliases: agy is Antigravity, Pi's allowance is its free OpenRouter requests, and nim is NVIDIA.
  const asked = provider ? String(provider).toLowerCase() : null;
  const only = ({ pi: "openrouter", nim: "nvidia" })[asked] ?? asked;
  const filtered = only ? {
    ...report,
    claude: only === "claude" ? report.claude : null,
    codex: only === "codex" ? report.codex : null,
    antigravity: only === "antigravity" || only === "agy" ? report.antigravity : null,
    others: (report.others ?? []).filter((p) => p.id === only),
  } : report;
  const status = sampleStatus(filtered, now);
  const lines = ["Usage Monitor", `${status.label}${status.stale ? " (stale)" : ""}`];
  const body = statusLines(filtered, now, w);
  if (!body.length) lines.push("", only ? `No readings for ${only}.` : "No providers signed in.");
  lines.push(...body);
  if (report.partial) lines.push("", "Some providers couldn't be read this time.");

  const charts = graph ? burndowns
    .filter((c) => !only || c.provider === only || (only === "agy" && c.provider === "antigravity"))
    .sort((a, b) => rank(a.provider) - rank(b.provider) || a.provider.localeCompare(b.provider) || String(a.group ?? "").localeCompare(String(b.group ?? ""))
      || a.length - b.length) : [];
  if (charts.length) {
    lines.push("", "-".repeat(w), ...wrap("Burndown  # left  . even pace  ^ now", w));
    for (const chart of charts) lines.push("", ...graphLines(chart, w, now));
  }
  return lines.join("\n");
}
