import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { quotaModelFilter } from "../../herdr-app/mods/usage-monitor/prompt-providers.js";
import { historyFile, openHistoryDatabase } from "./db.ts";

export const PARSER_VERSION = 2;
const DEFAULT_SYNC_BUDGET_MS = 3_000;
const CODEX_TWIN_WINDOW_MS = 5 * 60_000;
const MAX_CODEX_TURNS = 64;
const MAX_CODEX_RESPONSE_KEYS = 64;

export type Provider = "claude" | "codex" | "antigravity" | "pi";
export type LogRoot = { provider: Provider; path: string };

export interface TokenCounts {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  reasoning: number;
}

export interface SyncOptions {
  /** Soft wall-clock budget per sync call so large backfills never stall the UI. */
  budgetMs?: number;
  /** Optional lookback cap in ms; null/undefined collects all available history. */
  maxLookbackMs?: number | null;
}

export interface SyncStats {
  pendingFiles: number;
  processedFiles: number;
  totalFiles: number;
  scannedBytes: number;
}

type LogOffset = {
  byte_offset: number;
  modified_at: number;
  file_size: number | null;
  parser_version: number;
  state_json: string | null;
};

type ModelUse = {
  id: string;
  at: number;
  model: string;
  effort: string | null;
  modelProvider: string | null;
  sessionId: string | null;
  /** "rate-limited": a request the provider turned away with a 429 (Pi logs these). */
  sourceKind: "usage" | "turn" | "rate-limited";
  tokens: TokenCounts | null;
  promptTurnId?: string;
};

export type ModelActivity = {
  provider: Provider;
  at: number;
  model: string;
  effort: string | null;
};

type TokenVec = [number, number, number, number, number];

interface CodexRawTotals {
  input_tokens: number;
  cached_input_tokens: number;
  cache_write_input_tokens: number;
  output_tokens: number;
  reasoning_output_tokens: number;
}

interface CodexTurnMeta {
  model: string;
  effort: string | null;
}

interface CodexTwin {
  key: string;
  vec: TokenVec;
  at: number;
  cumulative: TokenVec | null;
  responseId: string;
  turnId: string;
}

interface CodexFileState {
  sessionHash?: string;
  modelProvider?: string;
  model?: string;
  effort?: string | null;
  fallbackAt?: number;
  forkReplay?: boolean;
  forkStartMs?: number;
  turns?: Record<string, CodexTurnMeta>;
  legacyTotals?: CodexRawTotals;
  modernPending?: TokenCounts;
  modernRecent?: CodexTwin[];
  pendingTwin?: CodexTwin | null;
  responseKeys?: Record<string, string>;
}

export function localLogs(): LogRoot[] {
  const codex = process.env.CODEX_HOME || join(homedir(), ".codex");
  const claude = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  const antigravity = process.env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), ".gemini", "antigravity-cli");
  const roots: LogRoot[] = [
    { provider: "codex", path: join(codex, "sessions") },
    { provider: "codex", path: join(codex, "archived_sessions") },
    { provider: "claude", path: join(claude, "projects") },
    { provider: "antigravity", path: join(antigravity, "brain") },
  ];
  if (!process.env.ANTIGRAVITY_APP_DATA_DIR) {
    roots.push({ provider: "antigravity", path: join(homedir(), ".gemini", "antigravity", "brain") });
  }
  // Pi keeps its sessions where its own settings say: PI_CODING_AGENT_SESSION_DIR, else the
  // sessions folder of PI_CODING_AGENT_DIR (~/.pi/agent).
  const pi = process.env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  roots.push({ provider: "pi", path: process.env.PI_CODING_AGENT_SESSION_DIR || join(pi, "sessions") });
  return roots;
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const shortHash = (value: string) => hash(value).slice(0, 16);
const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const label = (value: unknown): string | null =>
  typeof value === "string" && /^[a-z0-9][a-z0-9._:@/+\-]{0,199}$/i.test(value) ? value : null;
const nonEmptyString = (value: unknown): string =>
  typeof value === "string" && value.trim() ? value.trim() : "";
const toNonNegInt = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
const hasFiniteTokenField = (obj: Record<string, unknown> | undefined, keys: string[]): boolean =>
  Boolean(obj && keys.some((key) => typeof obj[key] === "number" && Number.isFinite(obj[key])));

const EFFORT_SUFFIX = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i;

function splitModelEffort(raw: string): { model: string; effort: string | null } {
  const match = EFFORT_SUFFIX.exec(raw);
  return match ? { model: match[1]!, effort: match[2]!.toLowerCase() } : { model: raw, effort: null };
}

function inferModelProvider(model: string, fallback: string): string {
  const lower = model.toLowerCase();
  if (lower.includes("claude")) return "anthropic";
  if (lower.startsWith("gpt") || /^o[1-9]\b|^o[1-9]-/.test(lower) || lower.includes("codex")) return "openai";
  if (lower.includes("gemini")) return "google";
  if (lower.includes("deepseek")) return "deepseek";
  if (lower.includes("grok")) return "xai";
  return fallback;
}

function zeroTokens(): TokenCounts {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}

function hasAnyTokens(tokens: TokenCounts): boolean {
  return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite > 0;
}

function tokenVec(tokens: TokenCounts): TokenVec {
  return [tokens.input, tokens.output, tokens.cacheRead, tokens.cacheWrite, tokens.reasoning];
}

function sameVec(left: TokenVec | null | undefined, right: TokenVec | null | undefined): boolean {
  return Boolean(left && right && left.length === right.length && left.every((value, i) => value === right[i]));
}

function addTokens(target: TokenCounts, delta: TokenCounts): void {
  target.input += delta.input;
  target.output += delta.output;
  target.cacheRead += delta.cacheRead;
  target.cacheWrite += delta.cacheWrite;
  target.reasoning += delta.reasoning;
}

function subtractTokens(tokens: TokenCounts, alreadyCounted: TokenCounts): TokenCounts {
  return {
    input: Math.max(0, tokens.input - alreadyCounted.input),
    output: Math.max(0, tokens.output - alreadyCounted.output),
    cacheRead: Math.max(0, tokens.cacheRead - alreadyCounted.cacheRead),
    cacheWrite: Math.max(0, tokens.cacheWrite - alreadyCounted.cacheWrite),
    reasoning: Math.max(0, tokens.reasoning - alreadyCounted.reasoning),
  };
}

function trimMap<T>(record: Record<string, T>, maxKeys: number): void {
  const keys = Object.keys(record);
  if (keys.length <= maxKeys) return;
  for (const key of keys.slice(0, keys.length - maxKeys)) delete record[key];
}

// ---- Claude Code ----

function claudeCacheWrite(usage: Record<string, unknown>): number {
  if (typeof usage.cache_creation_input_tokens === "number" && Number.isFinite(usage.cache_creation_input_tokens)) {
    return toNonNegInt(usage.cache_creation_input_tokens);
  }
  const nested = object(usage.cache_creation);
  if (!nested) return 0;
  let sum = 0;
  for (const value of Object.values(nested)) sum += toNonNegInt(value);
  return sum;
}

function parseClaudeLine(line: string, cutoff: number, logId: string): ModelUse | undefined {
  if (!/"type"\s*:\s*"assistant"/.test(line)) return;
  let event: Record<string, unknown> | undefined;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (event?.type !== "assistant") return;
  const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  if (!Number.isFinite(at) || at < cutoff) return;

  const message = object(event.message);
  const id = label(message?.id);
  const model = label(message?.model);
  if (!id || !model) return;

  const effort = label(event.perTurnEffort) ?? label(event.effort);
  const rawSession = nonEmptyString(event.sessionId ?? event.session_id) || logId;
  const sessionId = shortHash(`claude:${rawSession}`);
  const modelProvider = label(message?.provider) ?? inferModelProvider(model, "anthropic");

  const usage = object(message?.usage);
  const hasUsage = hasFiniteTokenField(usage, [
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens",
  ]) || Boolean(object(usage?.cache_creation));

  const tokens: TokenCounts | null = hasUsage && usage
    ? {
        input: toNonNegInt(usage.input_tokens),
        output: toNonNegInt(usage.output_tokens),
        cacheRead: toNonNegInt(usage.cache_read_input_tokens),
        cacheWrite: claudeCacheWrite(usage),
        reasoning: toNonNegInt(object(usage.output_tokens_details)?.thinking_tokens),
      }
    : null;

  return {
    id: hash(id),
    at,
    model,
    effort,
    modelProvider,
    sessionId,
    sourceKind: tokens ? "usage" : "turn",
    tokens,
  };
}

// ---- Pi ----

// Pi writes one JSON line per message. A reply is {type: "message", message: {role: "assistant",
// provider, model, usage: {input, output, cacheRead, cacheWrite, reasoning}, thinkingLevel}}, where
// input leaves out cache reads, as in Claude Code's logs. Message ids are unique within a session
// file, which is one session.
//
// Pi can reach one model by several routes (NVIDIA's own API, OpenRouter's free or paid tier), so
// a model is named the way Pi names it, after its route: "nvidia-nim/nvidia/nemotron-…".
function parsePiLine(line: string, cutoff: number, logId: string): ModelUse | undefined {
  if (!/"role"\s*:\s*"assistant"/.test(line)) return;
  let event: Record<string, unknown> | undefined;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  const message = object(event?.message);
  if (event?.type !== "message" || message?.role !== "assistant") return;
  const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  if (!Number.isFinite(at) || at < cutoff) return;

  const id = label(event.id);
  // OpenRouter marks a model alias with "~" ("~z-ai/glm-latest:free").
  const modelId = typeof message.model === "string" ? message.model.replace(/^~/, "") : "";
  const route = label(message.provider);
  const model = label(route && modelId ? `${route}/${modelId}` : modelId);
  if (!id || !model) return;
  const rateLimited = message.stopReason === "error" && /^\s*429\b/.test(nonEmptyString(message.errorMessage));

  const usage = object(message.usage);
  const tokens: TokenCounts | null = hasFiniteTokenField(usage, ["input", "output", "cacheRead", "cacheWrite"]) && usage
    ? {
        input: toNonNegInt(usage.input),
        output: toNonNegInt(usage.output),
        cacheRead: toNonNegInt(usage.cacheRead),
        cacheWrite: toNonNegInt(usage.cacheWrite),
        reasoning: toNonNegInt(usage.reasoning),
      }
    : null;

  return {
    id: hash(`${logId}:${id}`),
    at,
    model,
    effort: label(message.thinkingLevel),
    modelProvider: route ?? inferModelProvider(modelId, "unknown"),
    sessionId: shortHash(`pi:${logId}`),
    // A failed request is logged with every count at 0: activity, but no usage.
    sourceKind: tokens && hasAnyTokens(tokens) ? "usage" : rateLimited ? "rate-limited" : "turn",
    tokens: tokens && hasAnyTokens(tokens) ? tokens : null,
  };
}

// ---- Antigravity ----

function antigravityConversationId(filePath: string, logId: string): string {
  // .../brain/<conv-id>/.system_generated/logs/transcript.jsonl
  const logsDir = dirname(filePath);
  const sysDir = dirname(logsDir);
  if (basename(logsDir) === "logs" && basename(sysDir) === ".system_generated") {
    const conv = basename(dirname(sysDir));
    if (conv) return conv;
  }
  return logId;
}

function parseAntigravityLine(line: string, cutoff: number, logId: string, convId: string): ModelUse | undefined {
  if (!/"type"\s*:\s*"PLANNER_RESPONSE"/.test(line)) return;
  let event: Record<string, unknown> | undefined;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (event?.type !== "PLANNER_RESPONSE") return;
  const rawAt = event.created_at ?? event.timestamp;
  const at = typeof rawAt === "string" ? Date.parse(rawAt) : NaN;
  if (!Number.isFinite(at) || at < cutoff) return;

  const rawModel = label(event.model);
  const step = typeof event.step_index === "number" && Number.isFinite(event.step_index)
    ? String(event.step_index)
    : label(event.step_index);
  if (!rawModel || step === null) return;

  const parsed = splitModelEffort(rawModel);
  const explicitEffort = label(event.effort) ?? label(event.thinking_level);
  const modelProvider = label(event.provider) ?? inferModelProvider(parsed.model, "google");
  const sessionId = shortHash(`antigravity:${convId}`);

  const hasUsage = hasFiniteTokenField(event, [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
  ]);
  const tokens: TokenCounts | null = hasUsage
    ? {
        // Antigravity transcript input_tokens is already uncached.
        input: toNonNegInt(event.input_tokens),
        output: toNonNegInt(event.output_tokens),
        cacheRead: toNonNegInt(event.cache_read_tokens),
        cacheWrite: toNonNegInt(event.cache_write_tokens),
        reasoning: toNonNegInt(event.reasoning_tokens),
      }
    : null;

  return {
    id: hash(`${logId}:${step}`),
    at,
    model: parsed.model,
    effort: explicitEffort ?? parsed.effort,
    modelProvider,
    sessionId,
    sourceKind: tokens ? "usage" : "turn",
    tokens,
  };
}

// ---- OpenAI Codex ----

function codexUuidV7Ms(id: string): number | null {
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(id);
  return match ? Number.parseInt(match[1]! + match[2]!, 16) : null;
}

function codexNormalized(raw: Record<string, unknown>): TokenCounts {
  // Codex raw input_tokens includes cached_input_tokens and cache_write_input_tokens.
  const inputRaw = toNonNegInt(raw.input_tokens);
  const cacheRead = toNonNegInt(raw.cached_input_tokens);
  const cacheWrite = toNonNegInt(raw.cache_write_input_tokens);
  return {
    input: Math.max(0, inputRaw - cacheRead - cacheWrite),
    output: toNonNegInt(raw.output_tokens),
    cacheRead,
    cacheWrite,
    reasoning: toNonNegInt(raw.reasoning_output_tokens),
  };
}

function codexRawTotals(raw: Record<string, unknown>): CodexRawTotals {
  return {
    input_tokens: toNonNegInt(raw.input_tokens),
    cached_input_tokens: toNonNegInt(raw.cached_input_tokens),
    cache_write_input_tokens: toNonNegInt(raw.cache_write_input_tokens),
    output_tokens: toNonNegInt(raw.output_tokens),
    reasoning_output_tokens: toNonNegInt(raw.reasoning_output_tokens),
  };
}

function codexCloseInTime(left: number, right: number): boolean {
  if (!Number.isFinite(left) || !Number.isFinite(right)) return true;
  return Math.abs(left - right) <= CODEX_TWIN_WINDOW_MS;
}

function codexRememberModern(state: CodexFileState, twin: CodexTwin): void {
  state.modernRecent ??= [];
  state.modernRecent.push(twin);
  if (state.modernRecent.length > 8) state.modernRecent.shift();
}

function codexTakeModernTwin(
  state: CodexFileState,
  vec: TokenVec,
  at: number,
  cumulative: TokenVec | null,
  responseId: string,
  turnId: string,
): string | null {
  const recent = state.modernRecent;
  if (!recent?.length) return null;
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const candidate = recent[i]!;
    const cumulativeOk = !candidate.cumulative || !cumulative || sameVec(candidate.cumulative, cumulative);
    if (
      sameVec(candidate.vec, vec)
      && codexCloseInTime(candidate.at, at)
      && cumulativeOk
      && (!responseId || !candidate.responseId || responseId === candidate.responseId)
      && (!turnId || !candidate.turnId || turnId === candidate.turnId)
    ) {
      recent.splice(i, 1);
      return candidate.key;
    }
  }
  return null;
}

function codexMatchesPendingTwin(
  pending: CodexTwin | null | undefined,
  vec: TokenVec,
  at: number,
  cumulative: TokenVec | null,
  responseId: string,
  turnId: string,
): string | null {
  if (!pending) return null;
  if (!sameVec(pending.vec, vec) || !codexCloseInTime(pending.at, at)) return null;
  if (responseId && pending.responseId && responseId !== pending.responseId) return null;
  if (pending.cumulative && cumulative && !sameVec(pending.cumulative, cumulative)) return null;
  if (turnId && pending.turnId && turnId !== pending.turnId) return null;
  return pending.key;
}

function parseCodexLine(
  line: string,
  cutoff: number,
  logId: string,
  state: CodexFileState,
): ModelUse | undefined {
  if (!/"type"\s*:\s*"(session_meta|turn_context|token_usage_record|event_msg)"/.test(line)) return;
  if (/"type"\s*:\s*"event_msg"/.test(line) && !/"type"\s*:\s*"(token_count|task_started)"/.test(line)) return;

  let event: Record<string, unknown> | undefined;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (!event) return;
  const payload = object(event.payload) ?? {};
  const rawAt = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  const at = Number.isFinite(rawAt) ? rawAt : (state.fallbackAt ?? NaN);

  // Fork replay ends once we observe a turn with a UUIDv7 timestamp strictly newer than the child thread's creation.
  if (
    state.forkReplay
    && typeof state.forkStartMs === "number"
    && (event.type === "turn_context" || (event.type === "event_msg" && payload.type === "task_started"))
  ) {
    const turnId = nonEmptyString(payload.turn_id ?? payload.root_turn_id);
    const turnMs = codexUuidV7Ms(turnId);
    if (turnMs !== null && turnMs > state.forkStartMs) {
      state.forkReplay = false;
      state.pendingTwin = null;
      state.modernRecent = [];
    }
  }

  if (event.type === "session_meta") {
    const threadId = nonEmptyString(payload.id ?? payload.session_id ?? payload.thread_id);
    if (!state.sessionHash) {
      state.sessionHash = shortHash(`codex:${threadId || logId}`);
      const forkStartMs = threadId ? codexUuidV7Ms(threadId) : null;
      if (forkStartMs !== null && nonEmptyString(payload.forked_from_id ?? payload.parent_thread_id)) {
        state.forkReplay = true;
        state.forkStartMs = forkStartMs;
      }
    }
    if (!state.modelProvider) {
      state.modelProvider = label(payload.model_provider) ?? "openai";
    }
    if (state.fallbackAt === undefined) {
      const headerAt = typeof payload.timestamp === "string" ? Date.parse(payload.timestamp) : rawAt;
      if (Number.isFinite(headerAt)) state.fallbackAt = headerAt;
    }
    return;
  }

  if (event.type === "turn_context") {
    const turnId = label(payload.turn_id) ?? label(payload.root_turn_id);
    const model = label(payload.model);
    const effort = label(payload.effort);
    if (model) state.model = model;
    if (effort !== null || model) state.effort = effort;
    if (turnId && (model || state.model)) {
      state.turns ??= {};
      state.turns[turnId] = { model: model ?? state.model!, effort: effort ?? state.effort ?? null };
      trimMap(state.turns, MAX_CODEX_TURNS);
    }
    if (state.forkReplay || !Number.isFinite(at) || at < cutoff) return;
    if (turnId && model) {
      return {
        id: hash(turnId),
        at,
        model,
        effort,
        modelProvider: state.modelProvider ?? inferModelProvider(model, "openai"),
        sessionId: state.sessionHash ?? shortHash(`codex:${logId}`),
        sourceKind: "turn",
        tokens: null,
      };
    }
    return;
  }

  const sessionHash = (() => {
    const tid = nonEmptyString(payload.thread_id ?? payload.session_id ?? payload.threadId ?? payload.sessionId);
    return tid ? shortHash(`codex:${tid}`) : (state.sessionHash ?? shortHash(`codex:${logId}`));
  })();

  if (event.type === "token_usage_record") {
    const threadRaw = object(payload.thread_token_usage);
    if (state.forkReplay && threadRaw) {
      state.legacyTotals = codexRawTotals(threadRaw);
      state.modernPending = zeroTokens();
    }
    const usage = object(payload.usage);
    if (!usage) return;
    const tokens = codexNormalized(usage);
    if (!hasAnyTokens(tokens)) return;

    const turnId = nonEmptyString(payload.turn_id ?? payload.root_turn_id);
    const responseId = nonEmptyString(payload.response_id);
    const cumulativeRaw = threadRaw ?? object(payload.turn_token_usage);
    const cumulative = cumulativeRaw ? tokenVec(codexNormalized(cumulativeRaw)) : null;
    const vec = tokenVec(tokens);

    let dedupKey = responseId
      ? hash(`codex:resp:${responseId}`)
      : hash(`codex:turn:${sessionHash}:${turnId}:${String(event.timestamp ?? "")}:${vec.join(",")}`);

    const twinKey = codexMatchesPendingTwin(state.pendingTwin, vec, at, cumulative, responseId, turnId);
    if (responseId && state.responseKeys?.[responseId]) {
      dedupKey = state.responseKeys[responseId]!;
    } else if (twinKey) {
      dedupKey = twinKey;
      if (responseId) {
        state.responseKeys ??= {};
        state.responseKeys[responseId] = dedupKey;
        trimMap(state.responseKeys, MAX_CODEX_RESPONSE_KEYS);
      }
    }

    if (state.forkReplay) {
      if (!threadRaw && !twinKey) {
        state.modernPending ??= zeroTokens();
        addTokens(state.modernPending, tokens);
      }
      state.pendingTwin = null;
      codexRememberModern(state, { key: dedupKey, vec, at, cumulative, responseId, turnId });
      return;
    }

    if (!twinKey) {
      state.modernPending ??= zeroTokens();
      addTokens(state.modernPending, tokens);
    }
    state.pendingTwin = null;
    codexRememberModern(state, { key: dedupKey, vec, at, cumulative, responseId, turnId });

    if (!Number.isFinite(at) || at < cutoff) return;
    const ctx = (turnId && state.turns?.[turnId]) || { model: state.model ?? "unknown", effort: state.effort ?? null };
    return {
      id: dedupKey,
      at,
      model: ctx.model,
      effort: ctx.effort,
      modelProvider: state.modelProvider ?? inferModelProvider(ctx.model, "openai"),
      sessionId: sessionHash,
      sourceKind: "usage",
      tokens,
      promptTurnId: nonEmptyString(payload.root_turn_id) || turnId,
    };
  }

  if (event.type === "event_msg" && payload.type === "token_count") {
    const info = object(payload.info);
    if (!info) return;
    const totalsRaw = object(info.total_token_usage);
    const lastRaw = object(info.last_token_usage);
    const turnId = nonEmptyString(payload.turn_id ?? payload.root_turn_id);
    const responseId = nonEmptyString(payload.response_id);

    if (state.forkReplay && totalsRaw) {
      const current = codexRawTotals(totalsRaw);
      state.legacyTotals = current;
      state.modernPending = zeroTokens();
      state.pendingTwin = null;
      if (lastRaw) {
        const lastTokens = codexNormalized(lastRaw);
        const key = hash(`codex:legacy:${sessionHash}:${String(event.timestamp ?? "")}:${Object.values(current).join(",")}`);
        const twin: CodexTwin = {
          key,
          vec: tokenVec(lastTokens),
          at,
          cumulative: tokenVec(codexNormalized(totalsRaw)),
          responseId,
          turnId,
        };
        codexRememberModern(state, twin);
        state.pendingTwin = twin;
      }
      return;
    }

    state.pendingTwin = null;
    let deltaRaw: Record<string, unknown>;
    let keySeed: string;
    let reset = false;

    if (totalsRaw) {
      const current = codexRawTotals(totalsRaw);
      const prev = state.legacyTotals;
      const fields: Array<keyof CodexRawTotals> = [
        "input_tokens",
        "cached_input_tokens",
        "cache_write_input_tokens",
        "output_tokens",
        "reasoning_output_tokens",
      ];
      reset = Boolean(prev && fields.some((field) => current[field] < prev[field]));
      const delta: Record<string, number> = {};
      for (const field of fields) {
        delta[field] = !prev || reset ? current[field] : current[field] - prev[field];
      }
      state.legacyTotals = current;
      deltaRaw = delta;
      keySeed = `codex:legacy:${sessionHash}:${String(event.timestamp ?? "")}:${fields.map((f) => current[f]).join(",")}`;
    } else if (lastRaw) {
      deltaRaw = lastRaw;
      const norm = codexNormalized(lastRaw);
      keySeed = `codex:last:${sessionHash}:${String(event.timestamp ?? "")}:${tokenVec(norm).join(",")}`;
    } else {
      return;
    }

    let tokens = codexNormalized(deltaRaw);
    const cumulative = totalsRaw ? tokenVec(codexNormalized(totalsRaw)) : null;
    if (totalsRaw) {
      if (!reset && state.modernPending) {
        tokens = subtractTokens(tokens, state.modernPending);
      }
      state.modernPending = zeroTokens();
    }
    if (!hasAnyTokens(tokens)) return;

    const vec = tokenVec(tokens);
    let dedupKey = state.forkReplay && responseId ? hash(`codex:resp:${responseId}`) : hash(keySeed);
    let usedModernTwin = false;
    if (!reset) {
      const modernKey = codexTakeModernTwin(state, vec, at, cumulative, responseId, turnId);
      if (modernKey) {
        dedupKey = modernKey;
        usedModernTwin = true;
      }
    }

    if (state.forkReplay) {
      if (!usedModernTwin && !state.legacyTotals) {
        state.modernPending ??= zeroTokens();
        addTokens(state.modernPending, tokens);
      }
      state.pendingTwin = { key: dedupKey, vec, at, cumulative, responseId, turnId };
      return;
    }

    if (!usedModernTwin) {
      state.pendingTwin = { key: dedupKey, vec, at, cumulative, responseId, turnId };
    }

    if (!Number.isFinite(at) || at < cutoff) return;
    const ctx = (turnId && state.turns?.[turnId]) || { model: state.model ?? "unknown", effort: state.effort ?? null };
    return {
      id: dedupKey,
      at,
      model: ctx.model,
      effort: ctx.effort,
      modelProvider: state.modelProvider ?? inferModelProvider(ctx.model, "openai"),
      sessionId: sessionHash,
      sourceKind: "usage",
      tokens,
      promptTurnId: nonEmptyString(payload.root_turn_id) || turnId,
    };
  }
}

// ---- Streaming reader ----

async function readLog(
  path: string,
  start: number,
  end: number,
  provider: Provider,
  cutoff: number,
  logId: string,
  codexState: CodexFileState,
  observe?: (line: string, entry: ModelUse | undefined) => boolean,
) {
  const usage: ModelUse[] = [];
  let offset = start;
  let pending = Buffer.alloc(0);
  const convId = provider === "antigravity" ? antigravityConversationId(path, logId) : "";

  for await (const chunk of Bun.file(path).slice(start, end).stream()) {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    let lineStart = 0;
    for (let newline = bytes.indexOf(10); newline >= 0; newline = bytes.indexOf(10, lineStart)) {
      const line = bytes.toString("utf8", lineStart, newline);
      const entry = provider === "codex"
        ? parseCodexLine(line, cutoff, logId, codexState)
        : provider === "claude"
          ? parseClaudeLine(line, cutoff, logId)
          : provider === "pi"
            ? parsePiLine(line, cutoff, logId)
            : parseAntigravityLine(line, cutoff, logId, convId);
      if (observe) {
        if (!observe(line, entry)) return { usage, offset, interrupted: true };
      } else if (entry) usage.push(entry);
      lineStart = newline + 1;
    }
    offset += lineStart;
    pending = bytes.subarray(lineStart);
  }
  // An active session can be halfway through writing a line. Retry it on the next poll.
  return { usage, offset, interrupted: false };
}

function unavailable(error: unknown): boolean {
  return ["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes((error as NodeJS.ErrnoException)?.code ?? "");
}

async function logFiles({ provider, path }: LogRoot): Promise<string[]> {
  const root = resolve(path);
  const entries = await readdir(root, { recursive: provider !== "antigravity", withFileTypes: true }).catch((error) => {
    if (!unavailable(error)) throw error;
    return [];
  });
  if (provider === "antigravity") {
    const logs: string[] = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name === "transcript.jsonl") logs.push(join(entry.parentPath, entry.name));
      else if (entry.isDirectory()) logs.push(join(entry.parentPath, entry.name, ".system_generated", "logs", "transcript.jsonl"));
    }
    return logs;
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => join(entry.parentPath, entry.name));
}

type PromptActivity = {
  provider: Provider;
  at: number;
  through: number;
  preview: string;
  tokens: number;
  matchesQuota: boolean;
  context?: PromptModel;
  models: Map<string, PromptModel & { at: number }>;
};

type PromptModel = { model: string; effort: string | null };

type PromptQuery = {
  from: number;
  to: number;
  mode: "usage" | "burndown";
  provider?: string;
  group?: string;
  bucket?: string;
  model?: string;
  includeCache?: boolean;
};

type RecordPrompt = (key: string, at: number, text: string) => PromptActivity | undefined;
type PromptObserver = (line: string, entry: ModelUse | undefined) => PromptActivity | undefined;

function parsePromptEvent(line: string): Record<string, unknown> | undefined {
  try {
    return object(JSON.parse(line));
  } catch {
    return undefined;
  }
}

function extendPrompt(prompt: PromptActivity | undefined, at: number): void {
  if (prompt && Number.isFinite(at)) prompt.through = Math.max(prompt.through, at);
}

function recordPromptModel(prompt: PromptActivity, { model, effort }: PromptModel, at: number): void {
  if (model === "unknown") return;
  const key = `${model}\u0000${effort ?? ""}`;
  const previous = prompt.models.get(key);
  if (!previous || at > previous.at) prompt.models.set(key, { model, effort, at });
}

function promptModels(prompt: PromptActivity, from: number): PromptModel[] {
  const models = [...prompt.models.values()].sort((a, b) => b.at - a.at);
  const inInterval = models.filter(({ at }) => at >= from);
  const relevant = inInterval.length ? inInterval : models;
  if (!relevant.length) return prompt.context ? [prompt.context] : [];
  const recordedEffort = new Set(relevant.filter(({ effort }) => effort).map(({ model }) => model));
  return relevant.filter(({ model, effort }) => effort || !recordedEffort.has(model))
    .map(({ model, effort }) => ({ model, effort }));
}

// Display only user-authored text. Codex also records injected instructions and
// environment details as user-role messages.
function codexPromptText(payload: Record<string, unknown>): string {
  if (payload.type === "user_message") return nonEmptyString(payload.message);
  if (payload.type !== "message" || payload.role !== "user" || !Array.isArray(payload.content)) return "";
  const metadata = object(payload.internal_chat_message_metadata_passthrough);
  const kinds = metadata?.content_item_kinds;
  return payload.content.flatMap((item, index) => {
    const part = object(item);
    if (part?.type !== "input_text") return [];
    const value = nonEmptyString(part.text);
    if (Array.isArray(kinds)) return kinds[index] === "user.text" ? [value] : [];
    if (/^(?:<environment_context\b|<user_instructions\b|<permissions instructions\b|# AGENTS\.md\b)/i.test(value)) return [];
    return [value];
  }).join("\n").trim();
}

function promptPreview(text: string): string {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim();
  const prefix = Array.from(clean.slice(0, 361)).slice(0, 180).join("");
  return clean.length > prefix.length ? `${prefix}…` : prefix;
}

function codexPromptObserver(state: CodexFileState, logId: string, record: RecordPrompt): PromptObserver {
  const turns = new Map<string, PromptActivity>();
  let activeTurn = "";
  let previous: { turn: string; digest: string; source: string } | undefined;
  return (line, entry) => {
    if (state.forkReplay) return;
    if (entry?.tokens) return turns.get(entry.promptTurnId || activeTurn);
    if (!/"type"\s*:\s*"(turn_context|task_started|task_complete|turn_aborted|user_message|response_item)"/.test(line)) return;
    if (/"type"\s*:\s*"response_item"/.test(line) && !/"role"\s*:\s*"user"/.test(line)) return;
    const event = parsePromptEvent(line);
    const payload = object(event?.payload);
    const at = typeof event?.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    if (!payload || !Number.isFinite(at)) return;
    const eventType = event?.type === "event_msg" ? payload.type : event?.type;
    const turn = nonEmptyString(payload.root_turn_id ?? payload.turn_id);
    if ((eventType === "task_started" || eventType === "turn_context") && turn) {
      activeTurn = turn;
      const prompt = turns.get(turn);
      if (prompt && !prompt.context) prompt.context = state.turns?.[turn];
    } else if (eventType === "task_complete" || eventType === "turn_aborted") {
      extendPrompt(turns.get(turn || activeTurn), at);
      if (!turn || activeTurn === turn) activeTurn = "";
    } else if (eventType === "user_message" || eventType === "response_item") {
      const text = codexPromptText(payload);
      const metadata = object(payload.internal_chat_message_metadata_passthrough);
      const promptTurn = turn || nonEmptyString(metadata?.turn_id) || activeTurn;
      if (!text || !promptTurn) return;
      const digest = hash(text);
      if (previous?.turn === promptTurn && previous.digest === digest && previous.source !== eventType) {
        previous = undefined;
        return;
      }
      previous = { turn: promptTurn, digest, source: eventType };
      extendPrompt(turns.get(promptTurn), at);
      const prompt = record(`${state.sessionHash ?? logId}:${promptTurn}:${at}:${digest}`, at, text);
      if (prompt) {
        prompt.context = state.turns?.[promptTurn];
        turns.set(promptTurn, prompt);
      } else turns.delete(promptTurn);
    }
  };
}

function claudePromptObserver(logId: string, record: RecordPrompt): PromptObserver {
  const ancestry = new Map<string, PromptActivity | undefined>();
  let active: PromptActivity | undefined;
  return (line) => {
    if (!/"type"\s*:\s*"(user|assistant|attachment|system)"/.test(line)) return;
    const event = parsePromptEvent(line);
    if (!event || event.isSidechain) return;
    const { type, uuid } = event;
    if (type !== "user" && type !== "assistant" && type !== "attachment" && type !== "system") return;
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    const parent = nonEmptyString(event.parentUuid);
    let prompt = parent ? ancestry.get(parent) : event.parentUuid === null ? undefined : active;
    const message = object(event.message);
    if (type === "user" && message?.role === "user" && !event.isMeta && !event.isCompactSummary
      && !Object.hasOwn(event, "toolUseResult") && !event.sourceToolAssistantUUID) {
      const content = message.content;
      const toolResult = Array.isArray(content) && content.some((item) => object(item)?.type === "tool_result");
      const text = Array.isArray(content) ? content.flatMap((item) => {
        const part = object(item);
        return part?.type === "text" ? [nonEmptyString(part.text)] : [];
      }).join("\n").trim() : nonEmptyString(content);
      const injected = /^(?:<(?:local-command-|command-|task-notification\b|system-reminder\b)|\[Request interrupted\b)/i.test(text);
      const origin = object(event.origin)?.kind;
      if (!toolResult && !injected && event.rowSource !== "local" && event.rowSource !== "harness") {
        const human = (!origin || origin === "human") && (!event.turnOrigin || event.turnOrigin === "human")
          && event.promptSource !== "system";
        const session = nonEmptyString(event.sessionId ?? event.session_id) || logId;
        const key = nonEmptyString(uuid) || `${at}:${hash(text)}`;
        prompt = human ? record(`${session}:${key}`, at, text) : undefined;
        active = prompt;
      } else if (event.promptSource === "system" || event.turnOrigin === "task_notification") {
        prompt = undefined;
        active = undefined;
      }
    }
    if (typeof uuid === "string") ancestry.set(uuid, prompt);
    if (type === "system" && event.subtype === "turn_duration") extendPrompt(prompt, at);
    return prompt;
  };
}

// A prompt is a user message; the replies that follow, up to the next one, are its activity.
function piPromptObserver(logId: string, record: RecordPrompt): PromptObserver {
  let active: PromptActivity | undefined;
  return (line, entry) => {
    if (entry) return active;
    if (!/"role"\s*:\s*"user"/.test(line)) return;
    const event = parsePromptEvent(line);
    const message = object(event?.message);
    if (event?.type !== "message" || message?.role !== "user") return;
    const content = message.content;
    const text = Array.isArray(content) ? content.flatMap((item) => {
      const part = object(item);
      return part?.type === "text" ? [nonEmptyString(part.text)] : [];
    }).join("\n").trim() : nonEmptyString(content);
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    active = record(`${logId}:${nonEmptyString(event.id) || `${at}:${hash(text)}`}`, at, text);
  };
}

function antigravityPromptObserver(conversationId: string, record: RecordPrompt): PromptObserver {
  let active: PromptActivity | undefined;
  return (line, entry) => {
    if (entry) return active;
    if (!/"type"\s*:\s*"USER_INPUT"/.test(line)) return;
    const event = parsePromptEvent(line);
    if (event?.type !== "USER_INPUT") return;
    active = undefined;
    if (event.source && event.source !== "USER_EXPLICIT") return;
    const text = nonEmptyString(event.content);
    // The request is followed by editor, workspace, and settings metadata.
    const wrapped = /^<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text);
    if (!wrapped && /^<(?:USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)\b/.test(text)) return;
    const rawAt = event.created_at ?? event.timestamp;
    const at = typeof rawAt === "string" ? Date.parse(rawAt) : NaN;
    active = record(`${conversationId}:${at}:${event.step_index ?? ""}`, at, wrapped?.[1] ?? text);
  };
}

// Resolve chart details only when selected. The log is the source for prompts
// and their ordering, and SQLite supplies the same token counts as the chart.
export async function readPrompts(
  { from, to, mode, provider: providerFilter = "all", group, bucket, model = "all", includeCache = true }: PromptQuery,
  file = historyFile(),
  roots = localLogs(),
) {
  const matches = new Map<string, PromptActivity>();
  const result = (partial = false) => ({
    prompts: [...matches.values()].sort((a, b) => b.at - a.at).slice(0, 5)
      .map((prompt) => {
        const { provider, at, preview, tokens } = prompt;
        return { provider, at, preview, models: promptModels(prompt, from), ...(mode === "usage" ? { tokens } : {}) };
      }),
    total: matches.size,
    partial,
  });
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return result();

  const database = mode === "usage" && existsSync(file) ? openHistoryDatabase(file, true) : null;
  try {
    const hasTokens = database?.query<{ name: string }, []>("PRAGMA table_info(model_usage)").all()
      .some(({ name }) => name === "input_tokens");
    if (mode === "usage" && !hasTokens) return result();
    const usage = database?.query<PromptModel & { at: number; tokens: number }, [number, Provider, string, number, number, string, string]>(`
      SELECT model, effort, observed_at AS at, input_tokens + coalesce(output_tokens, 0)
        + ? * (coalesce(cache_read_tokens, 0) + coalesce(cache_write_tokens, 0)) AS tokens
      FROM model_usage
      WHERE provider = ? AND event_id = ? AND observed_at >= ? AND observed_at < ?
        AND (? = 'all' OR model = ?) AND input_tokens IS NOT NULL
    `);
    const seenEvents = new Set<string>();
    const deadline = Date.now() + 2_000;
    const paths = new Map<string, Provider>();
    const selectedRoots = roots.filter(({ provider }) => providerFilter === "all" || provider === providerFilter);
    for (const { provider, files } of await Promise.all(selectedRoots.map(async (root) => ({
      provider: root.provider, files: await logFiles(root),
    })))) {
      for (const path of files) paths.set(path, provider);
    }

    const candidates = [];
    for (const [path, provider] of paths) {
      if (Date.now() >= deadline) return result(true);
      try {
        const info = await stat(path);
        if (info.isFile() && info.mtimeMs >= from) candidates.push({ provider, path, info });
      } catch (error) {
        if (!unavailable(error)) throw error;
      }
    }
    candidates.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs);

    for (const { provider, path, info } of candidates) {
      if (Date.now() >= deadline) return result(true);
      const id = hash(`${provider}:${path}:${info.dev}:${info.ino}:${info.birthtimeMs}`);
      const state: CodexFileState = {};
      const prompts = new Map<string, PromptActivity>();
      const quotaFilter = mode === "burndown" ? quotaModelFilter(provider, group, bucket) : null;
      const record: RecordPrompt = (key, at, text) => {
        if (!text || !Number.isFinite(at) || at >= to) return;
        const preview = promptPreview(text);
        if (!preview) return;
        const existing = prompts.get(key);
        if (existing) return existing;
        const prompt: PromptActivity = {
          provider, at, through: at, preview, tokens: 0, matchesQuota: !quotaFilter, models: new Map(),
        };
        prompts.set(key, prompt);
        return prompt;
      };
      const observe = provider === "codex" ? codexPromptObserver(state, id, record)
        : provider === "claude" ? claudePromptObserver(id, record)
        : provider === "pi" ? piPromptObserver(id, record)
        : antigravityPromptObserver(antigravityConversationId(path, id), record);
      try {
        const cutoff = mode === "burndown" ? -Infinity : from;
        const { interrupted } = await readLog(path, 0, info.size, provider, cutoff, id, state, (line, entry) => {
          if (Date.now() >= deadline) return false;
          const prompt = observe(line, entry);
          if (!prompt || !entry) return true;
          extendPrompt(prompt, entry.at);
          if (mode === "burndown" && entry.at >= from && entry.at < to
            && (!quotaFilter || quotaFilter(entry.model))) {
            prompt.matchesQuota = true;
            recordPromptModel(prompt, entry, entry.at);
          }
          const eventKey = `${provider}:${entry.id}`;
          if (usage && entry.tokens && !seenEvents.has(eventKey)) {
            const row = usage.get(Number(includeCache), provider, entry.id, from, to, model, model);
            if (row) {
              prompt.tokens += row.tokens;
              if (row.tokens > 0) recordPromptModel(prompt, row, row.at);
              seenEvents.add(eventKey);
            }
          }
          return true;
        });
        for (const [key, prompt] of prompts) {
          if (!(mode === "usage" ? prompt.tokens > 0 : prompt.matchesQuota && prompt.through >= from)) continue;
          const matchKey = `${provider}:${key}`;
          const existing = matches.get(matchKey);
          if (existing) {
            existing.tokens += prompt.tokens;
            existing.context ??= prompt.context;
            for (const pair of prompt.models.values()) recordPromptModel(existing, pair, pair.at);
          } else matches.set(matchKey, prompt);
        }
        if (interrupted) return result(true);
      } catch (error) {
        if (!unavailable(error)) throw error;
      }
    }
    return result();
  } finally {
    database?.close();
  }
}

export function readModelUsage(from: number, through: number, file = historyFile()): ModelActivity[] {
  if (from > through || !existsSync(file)) return [];
  const db = openHistoryDatabase(file, true);
  try {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()) return [];
    return db.query<ModelActivity, [number, number]>(`
      SELECT provider, observed_at AS at, model, effort FROM model_usage
      WHERE observed_at BETWEEN ? AND ? ORDER BY observed_at
    `).all(from, through);
  } finally {
    db.close();
  }
}

export interface RouteActivity {
  requests: number;
  rateLimited: number;
  /** The most requests begun in any one clock minute. */
  busiestMinute: number;
  input: number;
  output: number;
  cacheRead: number;
}

/**
 * One agent's requests through the given routes (its model_provider, as Pi names them) since
 * `from`, for a provider that reports no quota of its own (NVIDIA NIM), or null when none.
 */
export function routeActivity(provider: Provider, routes: string[], from: number, file = historyFile()): RouteActivity | null {
  if (!routes.length || !existsSync(file)) return null;
  try {
    const db = openHistoryDatabase(file, true);
    try {
      if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()) return null;
      const marks = routes.map(() => "?").join(", ");
      const args = [provider, from, ...routes] as const;
      const where = `provider = ? AND observed_at >= ? AND model_provider IN (${marks})`;
      const totals = db.query<Omit<RouteActivity, "busiestMinute">, typeof args>(`
        SELECT count(*) AS requests,
          coalesce(sum(source_kind = 'rate-limited'), 0) AS rateLimited,
          coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output,
          coalesce(sum(cache_read_tokens), 0) AS cacheRead
        FROM model_usage WHERE ${where}
      `).get(...args);
      if (!totals?.requests) return null;
      const busiest = db.query<{ busiest: number }, typeof args>(`
        SELECT max(n) AS busiest FROM (SELECT count(*) AS n FROM model_usage WHERE ${where} GROUP BY observed_at / 60000)
      `).get(...args);
      return { ...totals, busiestMinute: busiest?.busiest ?? 0 };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

/** The latest observed activity timestamp for each provider in history.sqlite. */
export function latestModelActivity(file = historyFile()): Record<string, number> {
  if (!existsSync(file)) return {};
  try {
    const db = openHistoryDatabase(file, true);
    try {
      if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()) return {};
      const rows = db.query<{ provider: string; latest_at: number }, []>(`
        SELECT provider, MAX(observed_at) AS latest_at FROM model_usage
        GROUP BY provider
      `).all();
      const result: Record<string, number> = {};
      for (const row of rows) {
        if (row.provider && typeof row.latest_at === "number") {
          result[row.provider] = row.latest_at;
        }
      }
      return result;
    } finally {
      db.close();
    }
  } catch {
    return {};
  }
}

interface CandidateLog {
  provider: Provider;
  path: string;
  id: string;
  size: number;
  mtimeMs: number;
  start: number;
  previous: LogOffset | null;
}

/** Collect session metadata & token counts incrementally, newest files first within a time budget. */
export async function syncModelUsage(
  file = historyFile(),
  roots = localLogs(),
  now = Date.now(),
  options: SyncOptions = {},
): Promise<SyncStats> {
  const cutoff = options.maxLookbackMs != null && Number.isFinite(options.maxLookbackMs)
    ? now - options.maxLookbackMs
    : 0;
  const budgetMs = options.budgetMs ?? DEFAULT_SYNC_BUDGET_MS;
  const deadline = Number.isFinite(budgetMs) && budgetMs > 0 ? Date.now() + budgetMs : Infinity;

  const db = openHistoryDatabase(file);
  try {
    const lookup = db.query<LogOffset, [string]>(
      "SELECT byte_offset, modified_at, file_size, parser_version, state_json FROM model_log_offsets WHERE log_id = ?",
    );
    const insert = db.query(`
      INSERT INTO model_usage (
        provider, event_id, observed_at, model, effort,
        model_provider, session_id, source_kind,
        input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (provider, event_id) DO UPDATE SET
        observed_at = min(model_usage.observed_at, excluded.observed_at),
        effort = coalesce(model_usage.effort, excluded.effort),
        model_provider = coalesce(model_usage.model_provider, excluded.model_provider),
        session_id = coalesce(model_usage.session_id, excluded.session_id),
        source_kind = CASE
          WHEN excluded.input_tokens IS NOT NULL THEN 'usage'
          WHEN excluded.source_kind = 'rate-limited' THEN excluded.source_kind
          ELSE coalesce(model_usage.source_kind, excluded.source_kind)
        END,
        input_tokens = CASE
          WHEN excluded.input_tokens IS NULL THEN model_usage.input_tokens
          WHEN model_usage.input_tokens IS NULL THEN excluded.input_tokens
          ELSE max(model_usage.input_tokens, excluded.input_tokens)
        END,
        output_tokens = CASE
          WHEN excluded.output_tokens IS NULL THEN model_usage.output_tokens
          WHEN model_usage.output_tokens IS NULL THEN excluded.output_tokens
          ELSE max(model_usage.output_tokens, excluded.output_tokens)
        END,
        cache_read_tokens = CASE
          WHEN excluded.cache_read_tokens IS NULL THEN model_usage.cache_read_tokens
          WHEN model_usage.cache_read_tokens IS NULL THEN excluded.cache_read_tokens
          ELSE max(model_usage.cache_read_tokens, excluded.cache_read_tokens)
        END,
        cache_write_tokens = CASE
          WHEN excluded.cache_write_tokens IS NULL THEN model_usage.cache_write_tokens
          WHEN model_usage.cache_write_tokens IS NULL THEN excluded.cache_write_tokens
          ELSE max(model_usage.cache_write_tokens, excluded.cache_write_tokens)
        END,
        reasoning_tokens = CASE
          WHEN excluded.reasoning_tokens IS NULL THEN model_usage.reasoning_tokens
          WHEN model_usage.reasoning_tokens IS NULL THEN excluded.reasoning_tokens
          ELSE max(model_usage.reasoning_tokens, excluded.reasoning_tokens)
        END
    `);
    const save = db.query(`
      INSERT INTO model_log_offsets (log_id, byte_offset, modified_at, file_size, parser_version, state_json)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (log_id) DO UPDATE SET
        byte_offset = excluded.byte_offset,
        modified_at = excluded.modified_at,
        file_size = excluded.file_size,
        parser_version = excluded.parser_version,
        state_json = excluded.state_json
      WHERE excluded.parser_version > model_log_offsets.parser_version
         OR excluded.modified_at > model_log_offsets.modified_at
         OR (excluded.modified_at = model_log_offsets.modified_at AND excluded.byte_offset >= model_log_offsets.byte_offset)
         OR (model_log_offsets.file_size IS NOT NULL AND excluded.file_size < model_log_offsets.file_size)
    `);
    const commit = db.transaction((
      provider: Provider,
      id: string,
      modifiedAt: number,
      fileSize: number,
      delta: Awaited<ReturnType<typeof readLog>>,
      stateJson: string | null,
    ) => {
      for (const row of delta.usage) {
        insert.run(
          provider,
          row.id,
          row.at,
          row.model,
          row.effort,
          row.modelProvider,
          row.sessionId,
          row.sourceKind,
          row.tokens ? row.tokens.input : null,
          row.tokens ? row.tokens.output : null,
          row.tokens ? row.tokens.cacheRead : null,
          row.tokens ? row.tokens.cacheWrite : null,
          row.tokens ? row.tokens.reasoning : null,
        );
      }
      save.run(id, delta.offset, modifiedAt, fileSize, PARSER_VERSION, stateJson);
    });

    const dirty: CandidateLog[] = [];
    let totalFiles = 0;

    for (const root of roots) {
      const { provider } = root;
      for (const log of await logFiles(root)) {
        try {
          const info = await stat(log);
          if (!info.isFile()) continue;
          if (cutoff > 0 && info.mtimeMs < cutoff) continue;
          totalFiles += 1;
          const id = hash(`${provider}:${log}:${info.dev}:${info.ino}:${info.birthtimeMs}`);
          const previous = lookup.get(id) ?? null;
          const upToDate = previous
            && previous.parser_version >= PARSER_VERSION
            && previous.byte_offset === info.size
            && previous.modified_at === info.mtimeMs
            && (previous.file_size == null || previous.file_size === info.size);
          if (upToDate) continue;

          const canResume = Boolean(
            previous
            && previous.parser_version >= PARSER_VERSION
            && previous.byte_offset > 0
            && previous.byte_offset < info.size
            && (previous.file_size == null || info.size >= previous.file_size),
          );
          const start = canResume ? previous!.byte_offset : 0;
          if (start === info.size && previous && previous.parser_version >= PARSER_VERSION) continue;
          dirty.push({ provider, path: log, id, size: info.size, mtimeMs: info.mtimeMs, start, previous });
        } catch (error) {
          if (!unavailable(error)) throw error;
        }
      }
    }

    // Prioritize newest files so recent horizons (D / W) populate first during a large backfill.
    dirty.sort((a, b) => b.mtimeMs - a.mtimeMs);

    let processedFiles = 0;
    let scannedBytes = 0;

    for (const candidate of dirty) {
      if (processedFiles > 0 && Date.now() >= deadline) break;
      let codexState: CodexFileState = {};
      if (candidate.provider === "codex" && candidate.start > 0 && candidate.previous?.state_json) {
        try {
          codexState = JSON.parse(candidate.previous.state_json) as CodexFileState;
        } catch {
          codexState = {};
          candidate.start = 0;
        }
      }
      try {
        const delta = await readLog(
          candidate.path,
          candidate.start,
          candidate.size,
          candidate.provider,
          cutoff,
          candidate.id,
          codexState,
        );
        scannedBytes += Math.max(0, candidate.size - candidate.start);
        const stateJson = candidate.provider === "codex" && Object.keys(codexState).length > 0
          ? JSON.stringify(codexState)
          : null;
        const shouldCommit = delta.offset > candidate.start
          || (candidate.size === 0 && (candidate.previous?.parser_version ?? 0) < PARSER_VERSION);
        if (shouldCommit) {
          commit.immediate(candidate.provider, candidate.id, candidate.mtimeMs, candidate.size, delta, stateJson);
        }
        processedFiles += 1;
      } catch (error) {
        if (!unavailable(error)) throw error;
        processedFiles += 1;
      }
    }

    return {
      pendingFiles: Math.max(0, dirty.length - processedFiles),
      processedFiles,
      totalFiles,
      scannedBytes,
    };
  } finally {
    db.close();
  }
}
