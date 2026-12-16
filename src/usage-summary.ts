import type { FullReport } from "./fetcher.ts";

const SHORT_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "AGY",
  grok: "Grok",
  copilot: "Copilot",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM",
};

/** One provider in the compact summary: its % remaining, or a problem note instead. */
export interface SummaryPart {
  /** The report's key for it ("claude", "codex", "antigravity", or another provider's id). */
  id: string;
  name: string;
  remaining: number | null;
  note?: string;
  /** The model group a row covers, where a provider reports several (Antigravity). */
  group?: string;
  /** Set when the row isn't a 5-hour session: OpenRouter's free requests run for a UTC day. */
  span?: "day";
}

/** OpenRouter's free requests for the day as a readout row. */
function openRouterPart(report: FullReport, always: boolean): SummaryPart | null {
  const p = report.others?.find((entry) => entry.id === "openrouter");
  const day = p?.windows.find((w) => w.kind === "day");
  if (!p || p.problem || !day) return null;
  if (!always && day.used_percent <= 0) return null;
  return { id: "openrouter", name: SHORT_NAMES.openrouter!, remaining: Math.max(0, 100 - Math.round(day.used_percent)), span: "day" };
}

export function summaryParts(report: FullReport): SummaryPart[] {
  const parts: SummaryPart[] = [];

  // Claude 5h
  if (report.claude) {
    const s = report.claude.windows.find((w) => w.label.includes("5h")) ?? report.claude.windows[0];
    if (s) {
      parts.push({ id: "claude", name: "Claude", remaining: Math.max(0, 100 - Math.round(s.used_percent)) });
    }
  }

  // Codex 5h
  if (report.codex) {
    const s = report.codex.windows.find((w) => w.label.includes("5h")) ?? report.codex.windows[0];
    if (s) {
      parts.push({ id: "codex", name: "Codex", remaining: Math.max(0, 100 - Math.round(s.used_percent)) });
    }
  }

  // AGY: one row per model group (e.g. Gemini, Claude & GPT), each at its fullest 5h bucket
  if (report.antigravity) {
    const rows: Array<{ group: string; remaining: number }> = [];
    for (const g of report.antigravity.groups || []) {
      const values = (g.buckets || [])
        .filter((b) => b.label.includes("5h") || b.label.includes("Five Hour"))
        .map((b) => b.remaining_percent);
      if (values.length > 0) rows.push({ group: g.name, remaining: Math.max(...values) });
    }
    for (const row of rows) {
      parts.push({
        id: "antigravity",
        name: rows.length > 1 ? `AGY ${row.group}` : "AGY",
        remaining: row.remaining,
        ...(rows.length > 1 ? { group: row.group } : {}),
      });
    }
  }

  // Beside the 5h rows, OpenRouter's free requests join once some are used that day, so a key
  // nobody is spending from (Pi signed in but idle) stays out of the way.
  if (parts.length > 0) {
    const openrouter = openRouterPart(report, false);
    if (openrouter) parts.push(openrouter);
  }

  // Fallback to secondary providers if none of the primary 5h providers are active
  if (parts.length === 0 && report.others?.length) {
    for (const p of report.others) {
      const name = SHORT_NAMES[p.id] ?? p.id.charAt(0).toUpperCase() + p.id.slice(1);
      if (p.problem === "expired") {
        parts.push({ id: p.id, name, remaining: null, note: "auth expired" });
        continue;
      }
      if (p.id === "openrouter") {
        const openrouter = openRouterPart(report, true);
        if (openrouter) parts.push(openrouter);
        continue;
      }
      const sessionWindow = p.windows.find((w) => w.kind === "session") ?? p.windows[0];
      if (!sessionWindow) continue;
      parts.push({ id: p.id, name, remaining: Math.max(0, 100 - Math.round(sessionWindow.used_percent)) });
    }
  }

  return parts;
}

export function formatSummary(parts: SummaryPart[]): string {
  return parts
    .map((part) => (part.note ? `${part.name}: ${part.note}` : `${part.name} ${part.remaining}%`))
    .join(" · ");
}
