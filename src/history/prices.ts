import type { Database } from "bun:sqlite";
import { historyFile, openHistoryDatabase } from "./db.ts";

const day = 86_400_000;
const catalog = "https://models.dev/api.json";

// USD per million tokens. A missing cache rate means the standard input rate.
type Rate = { input: number; output: number; cache_read?: number; cache_write?: number };
type Price = Rate & { route: string; model: string; effective_at: number };
export type Cost = { usd: number; missing: number; estimated: number };
export const emptyCost = (): Cost => ({ usd: 0, missing: 0, estimated: 0 });

export function addCost(total: Cost, part: Cost) {
  total.usd += part.usd;
  total.missing += part.missing;
  total.estimated += part.estimated;
}

export function savePrices(db: Database, data: Record<string, { models: Record<string, { cost?: Rate }> }>, at: number) {
  const latest = db.query<Rate, [string, string]>(
    "SELECT * FROM api_prices WHERE route = ? AND model = ? ORDER BY effective_at DESC LIMIT 1",
  );
  const insert = db.query("INSERT INTO api_prices VALUES (?, ?, ?, ?, ?, ?, ?)");
  let valid = 0;
  for (const [route, provider] of Object.entries(data)) {
    for (const [model, entry] of Object.entries(provider?.models ?? {})) {
      const rate = entry?.cost;
      if (!rate) continue;
      const { input, output, cache_read = input, cache_write = input } = rate;
      if (![input, output, cache_read, cache_write].every(n => Number.isFinite(n) && n >= 0)) continue;
      valid++;
      const old = latest.get(route, model);
      if (old && old.input === input && old.output === output &&
          old.cache_read === cache_read && old.cache_write === cache_write) continue;
      insert.run(route, model, at, input, output, cache_read, cache_write);
    }
  }
  if (!valid) throw new Error("No usable API prices");
}

export async function refreshPrices(file = historyFile()) {
  const db = openHistoryDatabase(file);
  try {
    // Claim the daily check before fetching so concurrent polls share one request.
    const now = Date.now();
    const claim = db.run(`INSERT INTO price_check VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at WHERE checked_at <= ?`, [now, now - day]);
    if (!claim.changes) return;
    try {
      const response = await fetch(catalog, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Price catalog returned HTTP ${response.status}`);
      const data = await response.json();
      db.transaction(() => savePrices(db, data, Date.now())).immediate();
    } catch (error) {
      // Retry in an hour after a failed check.
      db.run("UPDATE price_check SET checked_at = ? WHERE checked_at = ?", [now - day + 3_600_000, now]);
      throw error;
    }
  } finally {
    db.close();
  }
}

export function priceLookup(db: Database) {
  const prices = new Map<string, Price[]>();
  if (db.query("SELECT 1 FROM sqlite_schema WHERE name = 'api_prices'").get()) {
    for (const price of db.query<Price, []>("SELECT * FROM api_prices ORDER BY effective_at DESC").all()) {
      const key = price.route + "/" + price.model;
      const history = prices.get(key) ?? [];
      history.push(price);
      prices.set(key, history);
    }
  }
  return (row: { provider: string; model: string; model_provider: string | null; observed_at: number },
          input: number, output: number, read: number, write: number): Cost => {
    if (!(input + output + read + write)) return emptyCost();
    const route = row.model_provider ?? (row.provider === "pi" ? row.model.split("/")[0] : null) ?? ({ codex: "openai", claude: "anthropic", antigravity: "google" } as Record<string, string>)[row.provider];
    const key = row.model.startsWith(route + "/") ? row.model : route + "/" + row.model;
    if (key.startsWith("openrouter/") && key.endsWith(":free")) return emptyCost();
    const history = prices.get(key);
    if (!history) return { usd: 0, missing: 1, estimated: 0 };
    const rate = history.find(p => p.effective_at <= row.observed_at) ?? history[history.length - 1]!;
    return {
      usd: (input * rate.input + output * rate.output + read * rate.cache_read! + write * rate.cache_write!) / 1e6,
      missing: 0,
      estimated: Number(rate.effective_at > row.observed_at),
    };
  };
}
