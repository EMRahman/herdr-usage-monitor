// @bun
// src/fetcher.ts
import { existsSync as existsSync3, mkdirSync as mkdirSync2, writeFileSync as writeFileSync2 } from "fs";
import { homedir as homedir4 } from "os";
import { basename as basename3, join as join4 } from "path";

// src/providers.ts
import { Database as Database2 } from "bun:sqlite";
import { createHash as createHash2 } from "crypto";
import {
  closeSync as closeSync2,
  existsSync as existsSync2,
  mkdtempSync,
  openSync as openSync2,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
  writeSync
} from "fs";
import { open } from "fs/promises";
import { homedir as homedir3, tmpdir } from "os";
import { basename as basename2, dirname as dirname3, join as join3 } from "path";

// src/history/model-usage.ts
import { createHash } from "crypto";
import { existsSync } from "fs";
import { readdir, stat } from "fs/promises";
import { homedir as homedir2 } from "os";
import { basename, dirname as dirname2, join as join2, resolve } from "path";

// herdr-app/mods/usage-monitor/prompt-providers.js
var words = (name) => name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
function quotaModelFilter(provider, group, bucket) {
  if (provider === "claude" && typeof bucket === "string") {
    const family = words(bucket).find((word) => word === "opus" || word === "sonnet");
    if (family)
      return (model) => words(model).includes(family);
  }
  if (provider !== "antigravity" || !group)
    return null;
  const groupWords = words(group);
  if (groupWords[0] === "gemini" && /^\d/.test(groupWords[1] ?? "")) {
    const modelName = `-${groupWords.join("-")}-`;
    return (model) => `-${words(model).join("-")}-`.includes(modelName);
  }
  const families = groupWords.filter((word) => word === "gemini" || word === "claude" || word === "gpt");
  if (!families.length)
    return null;
  return (model) => {
    const modelWords = words(model);
    return families.some((family) => modelWords.includes(family));
  };
}

// src/history/db.ts
import { Database } from "bun:sqlite";
import { closeSync, mkdirSync, openSync } from "fs";
import { homedir } from "os";
import { dirname, join } from "path";
var SCHEMA_VERSION = 3;
function historyFile() {
  if (process.env.HERDR_USAGE_HISTORY_FILE)
    return process.env.HERDR_USAGE_HISTORY_FILE;
  const data = process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
  return join(data, "herdr-usage-monitor", "history.sqlite");
}
function tableColumns(db, table) {
  const rows = db.query(`PRAGMA table_info(${table})`).all();
  return new Set(rows.map((row) => row.name));
}
function addColumnIfMissing(db, table, existing, name, definition) {
  if (existing.has(name))
    return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  existing.add(name);
}
function createV2Schema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS allowance_readings (
      provider TEXT NOT NULL,
      read_at NUMERIC NOT NULL,
      samples TEXT NOT NULL,
      PRIMARY KEY (provider, read_at)
    );
    CREATE INDEX IF NOT EXISTS allowance_readings_time ON allowance_readings (read_at);

    CREATE TABLE IF NOT EXISTS model_usage (
      provider TEXT NOT NULL,
      event_id TEXT NOT NULL,
      observed_at INTEGER NOT NULL,
      model TEXT NOT NULL,
      effort TEXT,
      model_provider TEXT,
      session_id TEXT,
      source_kind TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_write_tokens INTEGER,
      reasoning_tokens INTEGER,
      PRIMARY KEY (provider, event_id)
    );
    CREATE INDEX IF NOT EXISTS model_usage_time ON model_usage (observed_at);
    CREATE INDEX IF NOT EXISTS model_usage_model ON model_usage (provider, model, effort, observed_at);
    CREATE INDEX IF NOT EXISTS model_usage_historical ON model_usage (observed_at, provider, model);

    CREATE TABLE IF NOT EXISTS model_log_offsets (
      log_id TEXT PRIMARY KEY NOT NULL,
      byte_offset INTEGER NOT NULL,
      modified_at REAL NOT NULL,
      file_size INTEGER,
      parser_version INTEGER NOT NULL DEFAULT 2,
      state_json TEXT
    );
    PRAGMA user_version = ${SCHEMA_VERSION};
  `);
}
function migrateV1ToV2(db) {
  const usageCols = tableColumns(db, "model_usage");
  addColumnIfMissing(db, "model_usage", usageCols, "model_provider", "TEXT");
  addColumnIfMissing(db, "model_usage", usageCols, "session_id", "TEXT");
  addColumnIfMissing(db, "model_usage", usageCols, "source_kind", "TEXT");
  addColumnIfMissing(db, "model_usage", usageCols, "input_tokens", "INTEGER");
  addColumnIfMissing(db, "model_usage", usageCols, "output_tokens", "INTEGER");
  addColumnIfMissing(db, "model_usage", usageCols, "cache_read_tokens", "INTEGER");
  addColumnIfMissing(db, "model_usage", usageCols, "cache_write_tokens", "INTEGER");
  addColumnIfMissing(db, "model_usage", usageCols, "reasoning_tokens", "INTEGER");
  const offsetCols = tableColumns(db, "model_log_offsets");
  addColumnIfMissing(db, "model_log_offsets", offsetCols, "file_size", "INTEGER");
  addColumnIfMissing(db, "model_log_offsets", offsetCols, "parser_version", "INTEGER NOT NULL DEFAULT 1");
  addColumnIfMissing(db, "model_log_offsets", offsetCols, "state_json", "TEXT");
  db.exec(`
    CREATE INDEX IF NOT EXISTS model_usage_historical ON model_usage (observed_at, provider, model);
    PRAGMA user_version = ${SCHEMA_VERSION};
  `);
}
var BUSY_TIMEOUT_MS = 2000;
var isBusy = (error) => typeof error?.code === "string" && error.code.startsWith("SQLITE_BUSY");
function enableWal(db) {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (let delay = 5;; delay = Math.min(delay * 2, 50)) {
    try {
      const mode = db.query("PRAGMA journal_mode").get()?.journal_mode;
      if (mode === "wal")
        return;
      db.run("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() >= deadline)
        throw error;
      Bun.sleepSync(delay);
    }
  }
}
var schemaVersion = (db) => db.query("PRAGMA user_version").get()?.user_version ?? 0;
function openHistoryDatabase(file, readonly = false) {
  if (!readonly) {
    mkdirSync(dirname(file), { recursive: true, mode: 448 });
    closeSync(openSync(file, "a", 384));
  }
  const db = new Database(file, readonly ? { readonly: true } : { readwrite: true });
  try {
    db.run(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
    if (!readonly) {
      enableWal(db);
      if (schemaVersion(db) < SCHEMA_VERSION) {
        db.transaction(() => {
          const version = schemaVersion(db);
          if (version === 0)
            createV2Schema(db);
          else if (version === 1)
            migrateV1ToV2(db);
          if (version < 3)
            db.exec(`
            CREATE TABLE IF NOT EXISTS api_prices (
              route TEXT NOT NULL, model TEXT NOT NULL, effective_at INTEGER NOT NULL,
              input REAL NOT NULL, output REAL NOT NULL, cache_read REAL NOT NULL, cache_write REAL NOT NULL,
              PRIMARY KEY (route, model, effective_at)
            );
            CREATE TABLE IF NOT EXISTS price_check (id INTEGER PRIMARY KEY, checked_at INTEGER NOT NULL);
            PRAGMA user_version = 3;
          `);
        }).immediate();
      }
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

// src/history/model-usage.ts
var PARSER_VERSION = 2;
var DEFAULT_SYNC_BUDGET_MS = 3000;
var CODEX_TWIN_WINDOW_MS = 5 * 60000;
var MAX_CODEX_TURNS = 64;
var MAX_CODEX_RESPONSE_KEYS = 64;
function localLogs() {
  const codex = process.env.CODEX_HOME || join2(homedir2(), ".codex");
  const claude = process.env.CLAUDE_CONFIG_DIR || join2(homedir2(), ".claude");
  const antigravity = process.env.ANTIGRAVITY_APP_DATA_DIR || join2(homedir2(), ".gemini", "antigravity-cli");
  const roots = [
    { provider: "codex", path: join2(codex, "sessions") },
    { provider: "codex", path: join2(codex, "archived_sessions") },
    { provider: "claude", path: join2(claude, "projects") },
    { provider: "antigravity", path: join2(antigravity, "brain") }
  ];
  if (!process.env.ANTIGRAVITY_APP_DATA_DIR) {
    roots.push({ provider: "antigravity", path: join2(homedir2(), ".gemini", "antigravity", "brain") });
  }
  const pi = process.env.PI_CODING_AGENT_DIR || join2(homedir2(), ".pi", "agent");
  roots.push({ provider: "pi", path: process.env.PI_CODING_AGENT_SESSION_DIR || join2(pi, "sessions") });
  return roots;
}
var hash = (value) => createHash("sha256").update(value).digest("hex");
var shortHash = (value) => hash(value).slice(0, 16);
var object = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
var label = (value) => typeof value === "string" && /^[a-z0-9][a-z0-9._:@/+\-]{0,199}$/i.test(value) ? value : null;
var nonEmptyString = (value) => typeof value === "string" && value.trim() ? value.trim() : "";
var toNonNegInt = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
var hasFiniteTokenField = (obj, keys) => Boolean(obj && keys.some((key) => typeof obj[key] === "number" && Number.isFinite(obj[key])));
var EFFORT_SUFFIX = /^(.+)-(minimal|low|medium|high|xhigh|max)$/i;
function splitModelEffort(raw) {
  const match = EFFORT_SUFFIX.exec(raw);
  return match ? { model: match[1], effort: match[2].toLowerCase() } : { model: raw, effort: null };
}
function inferModelProvider(model, fallback) {
  const lower = model.toLowerCase();
  if (lower.includes("claude"))
    return "anthropic";
  if (lower.startsWith("gpt") || /^o[1-9]\b|^o[1-9]-/.test(lower) || lower.includes("codex"))
    return "openai";
  if (lower.includes("gemini"))
    return "google";
  if (lower.includes("deepseek"))
    return "deepseek";
  if (lower.includes("grok"))
    return "xai";
  return fallback;
}
function zeroTokens() {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}
function hasAnyTokens(tokens) {
  return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite > 0;
}
function tokenVec(tokens) {
  return [tokens.input, tokens.output, tokens.cacheRead, tokens.cacheWrite, tokens.reasoning];
}
function sameVec(left, right) {
  return Boolean(left && right && left.length === right.length && left.every((value, i) => value === right[i]));
}
function addTokens(target, delta) {
  target.input += delta.input;
  target.output += delta.output;
  target.cacheRead += delta.cacheRead;
  target.cacheWrite += delta.cacheWrite;
  target.reasoning += delta.reasoning;
}
function subtractTokens(tokens, alreadyCounted) {
  return {
    input: Math.max(0, tokens.input - alreadyCounted.input),
    output: Math.max(0, tokens.output - alreadyCounted.output),
    cacheRead: Math.max(0, tokens.cacheRead - alreadyCounted.cacheRead),
    cacheWrite: Math.max(0, tokens.cacheWrite - alreadyCounted.cacheWrite),
    reasoning: Math.max(0, tokens.reasoning - alreadyCounted.reasoning)
  };
}
function trimMap(record, maxKeys) {
  const keys = Object.keys(record);
  if (keys.length <= maxKeys)
    return;
  for (const key of keys.slice(0, keys.length - maxKeys))
    delete record[key];
}
function claudeCacheWrite(usage) {
  if (typeof usage.cache_creation_input_tokens === "number" && Number.isFinite(usage.cache_creation_input_tokens)) {
    return toNonNegInt(usage.cache_creation_input_tokens);
  }
  const nested = object(usage.cache_creation);
  if (!nested)
    return 0;
  let sum = 0;
  for (const value of Object.values(nested))
    sum += toNonNegInt(value);
  return sum;
}
function parseClaudeLine(line, cutoff, logId) {
  if (!/"type"\s*:\s*"assistant"/.test(line))
    return;
  let event;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (event?.type !== "assistant")
    return;
  const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  if (!Number.isFinite(at) || at < cutoff)
    return;
  const message = object(event.message);
  const id = label(message?.id);
  const model = label(message?.model);
  if (!id || !model)
    return;
  const effort = label(event.perTurnEffort) ?? label(event.effort);
  const rawSession = nonEmptyString(event.sessionId ?? event.session_id) || logId;
  const sessionId = shortHash(`claude:${rawSession}`);
  const modelProvider = label(message?.provider) ?? inferModelProvider(model, "anthropic");
  const usage = object(message?.usage);
  const hasUsage = hasFiniteTokenField(usage, [
    "input_tokens",
    "output_tokens",
    "cache_read_input_tokens",
    "cache_creation_input_tokens"
  ]) || Boolean(object(usage?.cache_creation));
  const tokens = hasUsage && usage ? {
    input: toNonNegInt(usage.input_tokens),
    output: toNonNegInt(usage.output_tokens),
    cacheRead: toNonNegInt(usage.cache_read_input_tokens),
    cacheWrite: claudeCacheWrite(usage),
    reasoning: toNonNegInt(object(usage.output_tokens_details)?.thinking_tokens)
  } : null;
  return {
    id: hash(id),
    at,
    model,
    effort,
    modelProvider,
    sessionId,
    sourceKind: tokens ? "usage" : "turn",
    tokens
  };
}
function parsePiLine(line, cutoff, logId) {
  if (!/"role"\s*:\s*"assistant"/.test(line))
    return;
  let event;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  const message = object(event?.message);
  if (event?.type !== "message" || message?.role !== "assistant")
    return;
  const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  if (!Number.isFinite(at) || at < cutoff)
    return;
  const id = label(event.id);
  const modelId = typeof message.model === "string" ? message.model.replace(/^~/, "") : "";
  const route = label(message.provider);
  const model = label(route && modelId ? `${route}/${modelId}` : modelId);
  if (!id || !model)
    return;
  const rateLimited = message.stopReason === "error" && /^\s*429\b/.test(nonEmptyString(message.errorMessage));
  const usage = object(message.usage);
  const tokens = hasFiniteTokenField(usage, ["input", "output", "cacheRead", "cacheWrite"]) && usage ? {
    input: toNonNegInt(usage.input),
    output: toNonNegInt(usage.output),
    cacheRead: toNonNegInt(usage.cacheRead),
    cacheWrite: toNonNegInt(usage.cacheWrite),
    reasoning: toNonNegInt(usage.reasoning)
  } : null;
  return {
    id: hash(`${logId}:${id}`),
    at,
    model,
    effort: label(message.thinkingLevel),
    modelProvider: route ?? inferModelProvider(modelId, "unknown"),
    sessionId: shortHash(`pi:${logId}`),
    sourceKind: tokens && hasAnyTokens(tokens) ? "usage" : rateLimited ? "rate-limited" : "turn",
    tokens: tokens && hasAnyTokens(tokens) ? tokens : null
  };
}
function antigravityConversationId(filePath, logId) {
  const logsDir = dirname2(filePath);
  const sysDir = dirname2(logsDir);
  if (basename(logsDir) === "logs" && basename(sysDir) === ".system_generated") {
    const conv = basename(dirname2(sysDir));
    if (conv)
      return conv;
  }
  return logId;
}
function parseAntigravityLine(line, cutoff, logId, convId) {
  if (!/"type"\s*:\s*"PLANNER_RESPONSE"/.test(line))
    return;
  let event;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (event?.type !== "PLANNER_RESPONSE")
    return;
  const rawAt = event.created_at ?? event.timestamp;
  const at = typeof rawAt === "string" ? Date.parse(rawAt) : NaN;
  if (!Number.isFinite(at) || at < cutoff)
    return;
  const rawModel = label(event.model);
  const step = typeof event.step_index === "number" && Number.isFinite(event.step_index) ? String(event.step_index) : label(event.step_index);
  if (!rawModel || step === null)
    return;
  const parsed = splitModelEffort(rawModel);
  const explicitEffort = label(event.effort) ?? label(event.thinking_level);
  const modelProvider = label(event.provider) ?? inferModelProvider(parsed.model, "google");
  const sessionId = shortHash(`antigravity:${convId}`);
  const hasUsage = hasFiniteTokenField(event, [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens"
  ]);
  const tokens = hasUsage ? {
    input: toNonNegInt(event.input_tokens),
    output: toNonNegInt(event.output_tokens),
    cacheRead: toNonNegInt(event.cache_read_tokens),
    cacheWrite: toNonNegInt(event.cache_write_tokens),
    reasoning: toNonNegInt(event.reasoning_tokens)
  } : null;
  return {
    id: hash(`${logId}:${step}`),
    at,
    model: parsed.model,
    effort: explicitEffort ?? parsed.effort,
    modelProvider,
    sessionId,
    sourceKind: tokens ? "usage" : "turn",
    tokens
  };
}
function codexUuidV7Ms(id) {
  const match = /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.exec(id);
  return match ? Number.parseInt(match[1] + match[2], 16) : null;
}
function codexNormalized(raw) {
  const inputRaw = toNonNegInt(raw.input_tokens);
  const cacheRead = toNonNegInt(raw.cached_input_tokens);
  const cacheWrite = toNonNegInt(raw.cache_write_input_tokens);
  return {
    input: Math.max(0, inputRaw - cacheRead - cacheWrite),
    output: toNonNegInt(raw.output_tokens),
    cacheRead,
    cacheWrite,
    reasoning: toNonNegInt(raw.reasoning_output_tokens)
  };
}
function codexRawTotals(raw) {
  return {
    input_tokens: toNonNegInt(raw.input_tokens),
    cached_input_tokens: toNonNegInt(raw.cached_input_tokens),
    cache_write_input_tokens: toNonNegInt(raw.cache_write_input_tokens),
    output_tokens: toNonNegInt(raw.output_tokens),
    reasoning_output_tokens: toNonNegInt(raw.reasoning_output_tokens)
  };
}
function codexCloseInTime(left, right) {
  if (!Number.isFinite(left) || !Number.isFinite(right))
    return true;
  return Math.abs(left - right) <= CODEX_TWIN_WINDOW_MS;
}
function codexRememberModern(state, twin) {
  state.modernRecent ??= [];
  state.modernRecent.push(twin);
  if (state.modernRecent.length > 8)
    state.modernRecent.shift();
}
function codexTakeModernTwin(state, vec, at, cumulative, responseId, turnId) {
  const recent = state.modernRecent;
  if (!recent?.length)
    return null;
  for (let i = recent.length - 1;i >= 0; i -= 1) {
    const candidate = recent[i];
    const cumulativeOk = !candidate.cumulative || !cumulative || sameVec(candidate.cumulative, cumulative);
    if (sameVec(candidate.vec, vec) && codexCloseInTime(candidate.at, at) && cumulativeOk && (!responseId || !candidate.responseId || responseId === candidate.responseId) && (!turnId || !candidate.turnId || turnId === candidate.turnId)) {
      recent.splice(i, 1);
      return candidate.key;
    }
  }
  return null;
}
function codexMatchesPendingTwin(pending, vec, at, cumulative, responseId, turnId) {
  if (!pending)
    return null;
  if (!sameVec(pending.vec, vec) || !codexCloseInTime(pending.at, at))
    return null;
  if (responseId && pending.responseId && responseId !== pending.responseId)
    return null;
  if (pending.cumulative && cumulative && !sameVec(pending.cumulative, cumulative))
    return null;
  if (turnId && pending.turnId && turnId !== pending.turnId)
    return null;
  return pending.key;
}
function parseCodexLine(line, cutoff, logId, state) {
  if (!/"type"\s*:\s*"(session_meta|turn_context|token_usage_record|event_msg)"/.test(line))
    return;
  if (/"type"\s*:\s*"event_msg"/.test(line) && !/"type"\s*:\s*"(token_count|task_started)"/.test(line))
    return;
  let event;
  try {
    event = object(JSON.parse(line));
  } catch {
    return;
  }
  if (!event)
    return;
  const payload = object(event.payload) ?? {};
  const rawAt = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
  const at = Number.isFinite(rawAt) ? rawAt : state.fallbackAt ?? NaN;
  if (state.forkReplay && typeof state.forkStartMs === "number" && (event.type === "turn_context" || event.type === "event_msg" && payload.type === "task_started")) {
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
      if (Number.isFinite(headerAt))
        state.fallbackAt = headerAt;
    }
    return;
  }
  if (event.type === "turn_context") {
    const turnId = label(payload.turn_id) ?? label(payload.root_turn_id);
    const model = label(payload.model);
    const effort = label(payload.effort);
    if (model)
      state.model = model;
    if (effort !== null || model)
      state.effort = effort;
    if (turnId && (model || state.model)) {
      state.turns ??= {};
      state.turns[turnId] = { model: model ?? state.model, effort: effort ?? state.effort ?? null };
      trimMap(state.turns, MAX_CODEX_TURNS);
    }
    if (state.forkReplay || !Number.isFinite(at) || at < cutoff)
      return;
    if (turnId && model) {
      return {
        id: hash(turnId),
        at,
        model,
        effort,
        modelProvider: state.modelProvider ?? inferModelProvider(model, "openai"),
        sessionId: state.sessionHash ?? shortHash(`codex:${logId}`),
        sourceKind: "turn",
        tokens: null
      };
    }
    return;
  }
  const sessionHash = (() => {
    const tid = nonEmptyString(payload.thread_id ?? payload.session_id ?? payload.threadId ?? payload.sessionId);
    return tid ? shortHash(`codex:${tid}`) : state.sessionHash ?? shortHash(`codex:${logId}`);
  })();
  if (event.type === "token_usage_record") {
    const threadRaw = object(payload.thread_token_usage);
    if (state.forkReplay && threadRaw) {
      state.legacyTotals = codexRawTotals(threadRaw);
      state.modernPending = zeroTokens();
    }
    const usage = object(payload.usage);
    if (!usage)
      return;
    const tokens = codexNormalized(usage);
    if (!hasAnyTokens(tokens))
      return;
    const turnId = nonEmptyString(payload.turn_id ?? payload.root_turn_id);
    const responseId = nonEmptyString(payload.response_id);
    const cumulativeRaw = threadRaw ?? object(payload.turn_token_usage);
    const cumulative = cumulativeRaw ? tokenVec(codexNormalized(cumulativeRaw)) : null;
    const vec = tokenVec(tokens);
    let dedupKey = responseId ? hash(`codex:resp:${responseId}`) : hash(`codex:turn:${sessionHash}:${turnId}:${String(event.timestamp ?? "")}:${vec.join(",")}`);
    const twinKey = codexMatchesPendingTwin(state.pendingTwin, vec, at, cumulative, responseId, turnId);
    if (responseId && state.responseKeys?.[responseId]) {
      dedupKey = state.responseKeys[responseId];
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
    if (!Number.isFinite(at) || at < cutoff)
      return;
    const ctx = turnId && state.turns?.[turnId] || { model: state.model ?? "unknown", effort: state.effort ?? null };
    return {
      id: dedupKey,
      at,
      model: ctx.model,
      effort: ctx.effort,
      modelProvider: state.modelProvider ?? inferModelProvider(ctx.model, "openai"),
      sessionId: sessionHash,
      sourceKind: "usage",
      tokens,
      promptTurnId: nonEmptyString(payload.root_turn_id) || turnId
    };
  }
  if (event.type === "event_msg" && payload.type === "token_count") {
    const info = object(payload.info);
    if (!info)
      return;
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
        const twin = {
          key,
          vec: tokenVec(lastTokens),
          at,
          cumulative: tokenVec(codexNormalized(totalsRaw)),
          responseId,
          turnId
        };
        codexRememberModern(state, twin);
        state.pendingTwin = twin;
      }
      return;
    }
    state.pendingTwin = null;
    let deltaRaw;
    let keySeed;
    let reset = false;
    if (totalsRaw) {
      const current = codexRawTotals(totalsRaw);
      const prev = state.legacyTotals;
      const fields = [
        "input_tokens",
        "cached_input_tokens",
        "cache_write_input_tokens",
        "output_tokens",
        "reasoning_output_tokens"
      ];
      reset = Boolean(prev && fields.some((field) => current[field] < prev[field]));
      const delta = {};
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
    if (!hasAnyTokens(tokens))
      return;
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
    if (!Number.isFinite(at) || at < cutoff)
      return;
    const ctx = turnId && state.turns?.[turnId] || { model: state.model ?? "unknown", effort: state.effort ?? null };
    return {
      id: dedupKey,
      at,
      model: ctx.model,
      effort: ctx.effort,
      modelProvider: state.modelProvider ?? inferModelProvider(ctx.model, "openai"),
      sessionId: sessionHash,
      sourceKind: "usage",
      tokens,
      promptTurnId: nonEmptyString(payload.root_turn_id) || turnId
    };
  }
}
async function readLog(path, start, end, provider, cutoff, logId, codexState, observe) {
  const usage = [];
  let offset = start;
  let pending = Buffer.alloc(0);
  const convId = provider === "antigravity" ? antigravityConversationId(path, logId) : "";
  for await (const chunk of Bun.file(path).slice(start, end).stream()) {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : Buffer.from(chunk);
    let lineStart = 0;
    for (let newline = bytes.indexOf(10);newline >= 0; newline = bytes.indexOf(10, lineStart)) {
      const line = bytes.toString("utf8", lineStart, newline);
      const entry = provider === "codex" ? parseCodexLine(line, cutoff, logId, codexState) : provider === "claude" ? parseClaudeLine(line, cutoff, logId) : provider === "pi" ? parsePiLine(line, cutoff, logId) : parseAntigravityLine(line, cutoff, logId, convId);
      if (observe) {
        if (!observe(line, entry))
          return { usage, offset, interrupted: true };
      } else if (entry)
        usage.push(entry);
      lineStart = newline + 1;
    }
    offset += lineStart;
    pending = bytes.subarray(lineStart);
  }
  return { usage, offset, interrupted: false };
}
function unavailable(error) {
  return ["ENOENT", "EACCES", "EPERM", "ENOTDIR"].includes(error?.code ?? "");
}
async function logFiles({ provider, path }) {
  const root = resolve(path);
  const entries = await readdir(root, { recursive: provider !== "antigravity", withFileTypes: true }).catch((error) => {
    if (!unavailable(error))
      throw error;
    return [];
  });
  if (provider === "antigravity") {
    const logs = [];
    for (const entry of entries) {
      if (entry.isFile() && entry.name === "transcript.jsonl")
        logs.push(join2(entry.parentPath, entry.name));
      else if (entry.isDirectory())
        logs.push(join2(entry.parentPath, entry.name, ".system_generated", "logs", "transcript.jsonl"));
    }
    return logs;
  }
  return entries.filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl")).map((entry) => join2(entry.parentPath, entry.name));
}
function parsePromptEvent(line) {
  try {
    return object(JSON.parse(line));
  } catch {
    return;
  }
}
function extendPrompt(prompt, at) {
  if (prompt && Number.isFinite(at))
    prompt.through = Math.max(prompt.through, at);
}
function recordPromptModel(prompt, { model, effort }, at) {
  if (model === "unknown")
    return;
  const key = `${model}\x00${effort ?? ""}`;
  const previous = prompt.models.get(key);
  if (!previous || at > previous.at)
    prompt.models.set(key, { model, effort, at });
}
function promptModels(prompt, from) {
  const models = [...prompt.models.values()].sort((a, b) => b.at - a.at);
  const inInterval = models.filter(({ at }) => at >= from);
  const relevant = inInterval.length ? inInterval : models;
  if (!relevant.length)
    return prompt.context ? [prompt.context] : [];
  const recordedEffort = new Set(relevant.filter(({ effort }) => effort).map(({ model }) => model));
  return relevant.filter(({ model, effort }) => effort || !recordedEffort.has(model)).map(({ model, effort }) => ({ model, effort }));
}
function codexPromptText(payload) {
  if (payload.type === "user_message")
    return nonEmptyString(payload.message);
  if (payload.type !== "message" || payload.role !== "user" || !Array.isArray(payload.content))
    return "";
  const metadata = object(payload.internal_chat_message_metadata_passthrough);
  const kinds = metadata?.content_item_kinds;
  return payload.content.flatMap((item, index) => {
    const part = object(item);
    if (part?.type !== "input_text")
      return [];
    const value = nonEmptyString(part.text);
    if (Array.isArray(kinds))
      return kinds[index] === "user.text" ? [value] : [];
    if (/^(?:<environment_context\b|<user_instructions\b|<permissions instructions\b|# AGENTS\.md\b)/i.test(value))
      return [];
    return [value];
  }).join(`
`).trim();
}
function promptPreview(text) {
  const clean = text.replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, " ").trim();
  const prefix = Array.from(clean.slice(0, 361)).slice(0, 180).join("");
  return clean.length > prefix.length ? `${prefix}\u2026` : prefix;
}
function codexPromptObserver(state, logId, record) {
  const turns = new Map;
  let activeTurn = "";
  let previous;
  return (line, entry) => {
    if (state.forkReplay)
      return;
    if (entry?.tokens)
      return turns.get(entry.promptTurnId || activeTurn);
    if (!/"type"\s*:\s*"(turn_context|task_started|task_complete|turn_aborted|user_message|response_item)"/.test(line))
      return;
    if (/"type"\s*:\s*"response_item"/.test(line) && !/"role"\s*:\s*"user"/.test(line))
      return;
    const event = parsePromptEvent(line);
    const payload = object(event?.payload);
    const at = typeof event?.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    if (!payload || !Number.isFinite(at))
      return;
    const eventType = event?.type === "event_msg" ? payload.type : event?.type;
    const turn = nonEmptyString(payload.root_turn_id ?? payload.turn_id);
    if ((eventType === "task_started" || eventType === "turn_context") && turn) {
      activeTurn = turn;
      const prompt = turns.get(turn);
      if (prompt && !prompt.context)
        prompt.context = state.turns?.[turn];
    } else if (eventType === "task_complete" || eventType === "turn_aborted") {
      extendPrompt(turns.get(turn || activeTurn), at);
      if (!turn || activeTurn === turn)
        activeTurn = "";
    } else if (eventType === "user_message" || eventType === "response_item") {
      const text = codexPromptText(payload);
      const metadata = object(payload.internal_chat_message_metadata_passthrough);
      const promptTurn = turn || nonEmptyString(metadata?.turn_id) || activeTurn;
      if (!text || !promptTurn)
        return;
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
      } else
        turns.delete(promptTurn);
    }
  };
}
function claudePromptObserver(logId, record) {
  const ancestry = new Map;
  let active;
  return (line) => {
    if (!/"type"\s*:\s*"(user|assistant|attachment|system)"/.test(line))
      return;
    const event = parsePromptEvent(line);
    if (!event || event.isSidechain)
      return;
    const { type, uuid } = event;
    if (type !== "user" && type !== "assistant" && type !== "attachment" && type !== "system")
      return;
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    const parent = nonEmptyString(event.parentUuid);
    let prompt = parent ? ancestry.get(parent) : event.parentUuid === null ? undefined : active;
    const message = object(event.message);
    if (type === "user" && message?.role === "user" && !event.isMeta && !event.isCompactSummary && !Object.hasOwn(event, "toolUseResult") && !event.sourceToolAssistantUUID) {
      const content = message.content;
      const toolResult = Array.isArray(content) && content.some((item) => object(item)?.type === "tool_result");
      const text = Array.isArray(content) ? content.flatMap((item) => {
        const part = object(item);
        return part?.type === "text" ? [nonEmptyString(part.text)] : [];
      }).join(`
`).trim() : nonEmptyString(content);
      const injected = /^(?:<(?:local-command-|command-|task-notification\b|system-reminder\b)|\[Request interrupted\b)/i.test(text);
      const origin = object(event.origin)?.kind;
      if (!toolResult && !injected && event.rowSource !== "local" && event.rowSource !== "harness") {
        const human = (!origin || origin === "human") && (!event.turnOrigin || event.turnOrigin === "human") && event.promptSource !== "system";
        const session = nonEmptyString(event.sessionId ?? event.session_id) || logId;
        const key = nonEmptyString(uuid) || `${at}:${hash(text)}`;
        prompt = human ? record(`${session}:${key}`, at, text) : undefined;
        active = prompt;
      } else if (event.promptSource === "system" || event.turnOrigin === "task_notification") {
        prompt = undefined;
        active = undefined;
      }
    }
    if (typeof uuid === "string")
      ancestry.set(uuid, prompt);
    if (type === "system" && event.subtype === "turn_duration")
      extendPrompt(prompt, at);
    return prompt;
  };
}
function piPromptObserver(logId, record) {
  let active;
  return (line, entry) => {
    if (entry)
      return active;
    if (!/"role"\s*:\s*"user"/.test(line))
      return;
    const event = parsePromptEvent(line);
    const message = object(event?.message);
    if (event?.type !== "message" || message?.role !== "user")
      return;
    const content = message.content;
    const text = Array.isArray(content) ? content.flatMap((item) => {
      const part = object(item);
      return part?.type === "text" ? [nonEmptyString(part.text)] : [];
    }).join(`
`).trim() : nonEmptyString(content);
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
    active = record(`${logId}:${nonEmptyString(event.id) || `${at}:${hash(text)}`}`, at, text);
  };
}
function antigravityPromptObserver(conversationId, record) {
  let active;
  return (line, entry) => {
    if (entry)
      return active;
    if (!/"type"\s*:\s*"USER_INPUT"/.test(line))
      return;
    const event = parsePromptEvent(line);
    if (event?.type !== "USER_INPUT")
      return;
    active = undefined;
    if (event.source && event.source !== "USER_EXPLICIT")
      return;
    const text = nonEmptyString(event.content);
    const wrapped = /^<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/.exec(text);
    if (!wrapped && /^<(?:USER_REQUEST|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)\b/.test(text))
      return;
    const rawAt = event.created_at ?? event.timestamp;
    const at = typeof rawAt === "string" ? Date.parse(rawAt) : NaN;
    active = record(`${conversationId}:${at}:${event.step_index ?? ""}`, at, wrapped?.[1] ?? text);
  };
}
async function readPrompts({ from, to, mode, provider: providerFilter = "all", group, bucket, model = "all", includeCache = true }, file = historyFile(), roots = localLogs()) {
  const matches = new Map;
  const result = (partial = false) => ({
    prompts: [...matches.values()].sort((a, b) => b.at - a.at).slice(0, 5).map((prompt) => {
      const { provider, at, preview, tokens } = prompt;
      return { provider, at, preview, models: promptModels(prompt, from), ...mode === "usage" ? { tokens } : {} };
    }),
    total: matches.size,
    partial
  });
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to)
    return result();
  const database = mode === "usage" && existsSync(file) ? openHistoryDatabase(file, true) : null;
  try {
    const hasTokens = database?.query("PRAGMA table_info(model_usage)").all().some(({ name }) => name === "input_tokens");
    if (mode === "usage" && !hasTokens)
      return result();
    const usage = database?.query(`
      SELECT model, effort, observed_at AS at, input_tokens + coalesce(output_tokens, 0)
        + ? * (coalesce(cache_read_tokens, 0) + coalesce(cache_write_tokens, 0)) AS tokens
      FROM model_usage
      WHERE provider = ? AND event_id = ? AND observed_at >= ? AND observed_at < ?
        AND (? = 'all' OR model = ?) AND input_tokens IS NOT NULL
    `);
    const seenEvents = new Set;
    const deadline = Date.now() + 2000;
    const paths = new Map;
    const selectedRoots = roots.filter(({ provider }) => providerFilter === "all" || provider === providerFilter);
    for (const { provider, files } of await Promise.all(selectedRoots.map(async (root) => ({
      provider: root.provider,
      files: await logFiles(root)
    })))) {
      for (const path of files)
        paths.set(path, provider);
    }
    const candidates = [];
    for (const [path, provider] of paths) {
      if (Date.now() >= deadline)
        return result(true);
      try {
        const info = await stat(path);
        if (info.isFile() && info.mtimeMs >= from)
          candidates.push({ provider, path, info });
      } catch (error) {
        if (!unavailable(error))
          throw error;
      }
    }
    candidates.sort((a, b) => b.info.mtimeMs - a.info.mtimeMs);
    for (const { provider, path, info } of candidates) {
      if (Date.now() >= deadline)
        return result(true);
      const id = hash(`${provider}:${path}:${info.dev}:${info.ino}:${info.birthtimeMs}`);
      const state = {};
      const prompts = new Map;
      const quotaFilter = mode === "burndown" ? quotaModelFilter(provider, group, bucket) : null;
      const record = (key, at, text) => {
        if (!text || !Number.isFinite(at) || at >= to)
          return;
        const preview = promptPreview(text);
        if (!preview)
          return;
        const existing = prompts.get(key);
        if (existing)
          return existing;
        const prompt = {
          provider,
          at,
          through: at,
          preview,
          tokens: 0,
          matchesQuota: !quotaFilter,
          models: new Map
        };
        prompts.set(key, prompt);
        return prompt;
      };
      const observe = provider === "codex" ? codexPromptObserver(state, id, record) : provider === "claude" ? claudePromptObserver(id, record) : provider === "pi" ? piPromptObserver(id, record) : antigravityPromptObserver(antigravityConversationId(path, id), record);
      try {
        const cutoff = mode === "burndown" ? -Infinity : from;
        const { interrupted } = await readLog(path, 0, info.size, provider, cutoff, id, state, (line, entry) => {
          if (Date.now() >= deadline)
            return false;
          const prompt = observe(line, entry);
          if (!prompt || !entry)
            return true;
          extendPrompt(prompt, entry.at);
          if (mode === "burndown" && entry.at >= from && entry.at < to && (!quotaFilter || quotaFilter(entry.model))) {
            prompt.matchesQuota = true;
            recordPromptModel(prompt, entry, entry.at);
          }
          const eventKey = `${provider}:${entry.id}`;
          if (usage && entry.tokens && !seenEvents.has(eventKey)) {
            const row = usage.get(Number(includeCache), provider, entry.id, from, to, model, model);
            if (row) {
              prompt.tokens += row.tokens;
              if (row.tokens > 0)
                recordPromptModel(prompt, row, row.at);
              seenEvents.add(eventKey);
            }
          }
          return true;
        });
        for (const [key, prompt] of prompts) {
          if (!(mode === "usage" ? prompt.tokens > 0 : prompt.matchesQuota && prompt.through >= from))
            continue;
          const matchKey = `${provider}:${key}`;
          const existing = matches.get(matchKey);
          if (existing) {
            existing.tokens += prompt.tokens;
            existing.context ??= prompt.context;
            for (const pair of prompt.models.values())
              recordPromptModel(existing, pair, pair.at);
          } else
            matches.set(matchKey, prompt);
        }
        if (interrupted)
          return result(true);
      } catch (error) {
        if (!unavailable(error))
          throw error;
      }
    }
    return result();
  } finally {
    database?.close();
  }
}
function readModelUsage(from, through, file = historyFile()) {
  if (from > through || !existsSync(file))
    return [];
  const db = openHistoryDatabase(file, true);
  try {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get())
      return [];
    return db.query(`
      SELECT provider, observed_at AS at, model, effort FROM model_usage
      WHERE observed_at BETWEEN ? AND ? ORDER BY observed_at
    `).all(from, through);
  } finally {
    db.close();
  }
}
function routeActivity(provider, routes, from, file = historyFile()) {
  if (!routes.length || !existsSync(file))
    return null;
  try {
    const db = openHistoryDatabase(file, true);
    try {
      if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get())
        return null;
      const marks = routes.map(() => "?").join(", ");
      const args = [provider, from, ...routes];
      const where = `provider = ? AND observed_at >= ? AND model_provider IN (${marks})`;
      const totals = db.query(`
        SELECT count(*) AS requests,
          coalesce(sum(source_kind = 'rate-limited'), 0) AS rateLimited,
          coalesce(sum(input_tokens), 0) AS input, coalesce(sum(output_tokens), 0) AS output,
          coalesce(sum(cache_read_tokens), 0) AS cacheRead
        FROM model_usage WHERE ${where}
      `).get(...args);
      if (!totals?.requests)
        return null;
      const busiest = db.query(`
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
function latestModelActivity(file = historyFile()) {
  if (!existsSync(file))
    return {};
  try {
    const db = openHistoryDatabase(file, true);
    try {
      if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get())
        return {};
      const rows = db.query(`
        SELECT provider, MAX(observed_at) AS latest_at FROM model_usage
        GROUP BY provider
      `).all();
      const result = {};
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
async function syncModelUsage(file = historyFile(), roots = localLogs(), now = Date.now(), options = {}) {
  const cutoff = options.maxLookbackMs != null && Number.isFinite(options.maxLookbackMs) ? now - options.maxLookbackMs : 0;
  const budgetMs = options.budgetMs ?? DEFAULT_SYNC_BUDGET_MS;
  const deadline = Number.isFinite(budgetMs) && budgetMs > 0 ? Date.now() + budgetMs : Infinity;
  const db = openHistoryDatabase(file);
  try {
    const lookup = db.query("SELECT byte_offset, modified_at, file_size, parser_version, state_json FROM model_log_offsets WHERE log_id = ?");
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
    const commit = db.transaction((provider, id, modifiedAt, fileSize, delta, stateJson) => {
      for (const row of delta.usage) {
        insert.run(provider, row.id, row.at, row.model, row.effort, row.modelProvider, row.sessionId, row.sourceKind, row.tokens ? row.tokens.input : null, row.tokens ? row.tokens.output : null, row.tokens ? row.tokens.cacheRead : null, row.tokens ? row.tokens.cacheWrite : null, row.tokens ? row.tokens.reasoning : null);
      }
      save.run(id, delta.offset, modifiedAt, fileSize, PARSER_VERSION, stateJson);
    });
    const dirty = [];
    let totalFiles = 0;
    for (const root of roots) {
      const { provider } = root;
      for (const log of await logFiles(root)) {
        try {
          const info = await stat(log);
          if (!info.isFile())
            continue;
          if (cutoff > 0 && info.mtimeMs < cutoff)
            continue;
          totalFiles += 1;
          const id = hash(`${provider}:${log}:${info.dev}:${info.ino}:${info.birthtimeMs}`);
          const previous = lookup.get(id) ?? null;
          const upToDate = previous && previous.parser_version >= PARSER_VERSION && previous.byte_offset === info.size && previous.modified_at === info.mtimeMs && (previous.file_size == null || previous.file_size === info.size);
          if (upToDate)
            continue;
          const canResume = Boolean(previous && previous.parser_version >= PARSER_VERSION && previous.byte_offset > 0 && previous.byte_offset < info.size && (previous.file_size == null || info.size >= previous.file_size));
          const start = canResume ? previous.byte_offset : 0;
          if (start === info.size && previous && previous.parser_version >= PARSER_VERSION)
            continue;
          dirty.push({ provider, path: log, id, size: info.size, mtimeMs: info.mtimeMs, start, previous });
        } catch (error) {
          if (!unavailable(error))
            throw error;
        }
      }
    }
    dirty.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let processedFiles = 0;
    let scannedBytes = 0;
    for (const candidate of dirty) {
      if (processedFiles > 0 && Date.now() >= deadline)
        break;
      let codexState = {};
      if (candidate.provider === "codex" && candidate.start > 0 && candidate.previous?.state_json) {
        try {
          codexState = JSON.parse(candidate.previous.state_json);
        } catch {
          codexState = {};
          candidate.start = 0;
        }
      }
      try {
        const delta = await readLog(candidate.path, candidate.start, candidate.size, candidate.provider, cutoff, candidate.id, codexState);
        scannedBytes += Math.max(0, candidate.size - candidate.start);
        const stateJson = candidate.provider === "codex" && Object.keys(codexState).length > 0 ? JSON.stringify(codexState) : null;
        const shouldCommit = delta.offset > candidate.start || candidate.size === 0 && (candidate.previous?.parser_version ?? 0) < PARSER_VERSION;
        if (shouldCommit) {
          commit.immediate(candidate.provider, candidate.id, candidate.mtimeMs, candidate.size, delta, stateJson);
        }
        processedFiles += 1;
      } catch (error) {
        if (!unavailable(error))
          throw error;
        processedFiles += 1;
      }
    }
    return {
      pendingFiles: Math.max(0, dirty.length - processedFiles),
      processedFiles,
      totalFiles,
      scannedBytes
    };
  } finally {
    db.close();
  }
}

// src/providers.ts
var MAX_READ_BYTES = 1024 * 1024;
var COMMAND_TIMEOUT_MS = 4000;
var HTTP_TIMEOUT_MS = 3500;
var USER_AGENT = "herdr-usage-monitor";
var record = (value) => value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
var text = (value) => typeof value === "string" && value.trim() ? value.trim() : null;
var number = (value) => {
  const parsed = typeof value === "string" && value.trim() ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null;
};
var percent = (value) => Math.round(Math.min(100, Math.max(0, value)) * 10) / 10;
function resolveBinary(name) {
  const found = Bun.which(name);
  if (found)
    return found;
  const extraDirs = [
    join3(homedir3(), ".local", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin"
  ];
  for (const dir of extraDirs) {
    const candidate = join3(dir, name);
    if (existsSync2(candidate))
      return candidate;
  }
  return null;
}
function siblingDirs(home, prefix) {
  try {
    return readdirSync(home, { withFileTypes: true }).filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix)).map((entry) => join3(home, entry.name)).sort();
  } catch {
    return [];
  }
}
function parseJson(source) {
  if (source === null)
    return null;
  try {
    return JSON.parse(source);
  } catch {
    return null;
  }
}
function readText(path) {
  let fd;
  try {
    fd = openSync2(path, "r");
    const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
    let size = 0;
    for (let read = 1;read > 0 && size <= MAX_READ_BYTES; size += read) {
      read = readSync(fd, buffer, size, buffer.length - size, null);
    }
    return size > MAX_READ_BYTES ? null : buffer.toString("utf8", 0, size);
  } catch {
    return null;
  } finally {
    if (fd !== undefined)
      closeSync2(fd);
  }
}
async function readCapped(stream) {
  if (!stream)
    return "";
  const reader = stream.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;; ) {
      const { done, value } = await reader.read();
      if (done)
        break;
      size += value.byteLength;
      if (size > MAX_READ_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}
function isoTime(value) {
  const n = number(value);
  if (n !== null && n > 0)
    return new Date(n < 1000000000000 ? n * 1000 : n).toISOString();
  const s = text(value);
  if (!s)
    return null;
  const parsed = Date.parse(s);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
}
function epochMs(value) {
  const iso = isoTime(value);
  return iso === null ? null : Date.parse(iso);
}
function jwtClaims(token) {
  const payload = token.split(".")[1];
  if (!payload)
    return {};
  try {
    return record(JSON.parse(Buffer.from(payload, "base64url").toString("utf8")));
  } catch {
    return {};
  }
}
function jwtExpiry(token) {
  const exp = number(jwtClaims(token)["exp"]);
  return exp === null ? null : exp * 1000;
}
function kindOf(seconds, fallback) {
  if (seconds === null || seconds <= 0)
    return fallback;
  if (seconds <= 6 * 3600)
    return "session";
  if (seconds <= 36 * 3600)
    return "day";
  if (seconds <= 8 * 86400)
    return "week";
  return "month";
}
var promptedServices = new Set;
var xml = (value) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
var loginSessionJobs = 0;
async function launchctl(args, timeoutMs = COMMAND_TIMEOUT_MS) {
  const child = Bun.spawn(["launchctl", ...args], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  const timer = setTimeout(() => child.kill(), Math.max(50, timeoutMs));
  try {
    return await child.exited;
  } finally {
    clearTimeout(timer);
  }
}
async function readKeychainInLoginSession(service, account, timeoutMs) {
  if (process.platform !== "darwin" || typeof process.getuid !== "function" || timeoutMs < 150)
    return null;
  const args = ["/usr/bin/security", "find-generic-password", "-s", service, ...account ? ["-a", account] : [], "-w"];
  const domain = `gui/${process.getuid()}`;
  const label = `dev.herdr.usage-monitor.keychain.${process.pid}.${Date.now()}.${++loginSessionJobs}`;
  const dir = mkdtempSync(join3(tmpdir(), "herdr-usage-keychain-"));
  const fifo = join3(dir, "out");
  const plist = join3(dir, "job.plist");
  let pipe;
  try {
    if (Bun.spawnSync(["mkfifo", "-m", "600", fifo]).exitCode !== 0)
      return null;
    writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array><key>StandardOutPath</key><string>${xml(fifo)}</string><key>StandardErrorPath</key><string>/dev/null</string><key>RunAtLoad</key><true/></dict></plist>
`, { mode: 384 });
    const handle = pipe = await open(fifo, "r+");
    let gaveUp = false;
    const giveUp = () => {
      gaveUp = true;
      try {
        writeSync(handle.fd, `
`);
      } catch {}
    };
    const reading = (async () => {
      const buffer = Buffer.alloc(MAX_READ_BYTES + 1);
      let size = 0;
      let line = -1;
      while (line === -1 && size <= MAX_READ_BYTES) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0)
          break;
        size += bytesRead;
        line = buffer.subarray(0, size).indexOf(10);
      }
      return line === -1 ? null : buffer.toString("utf8", 0, line).trim();
    })().catch(() => null);
    const timer = setTimeout(giveUp, timeoutMs);
    try {
      if (await launchctl(["bootstrap", domain, plist], timeoutMs).catch(() => -1) !== 0)
        giveUp();
      const value = await reading;
      return gaveUp || !value ? null : value;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  } finally {
    await launchctl(["bootout", `${domain}/${label}`], Math.min(500, timeoutMs)).catch(() => {
      return;
    });
    await pipe?.close().catch(() => {
      return;
    });
    rmSync(dir, { recursive: true, force: true });
  }
}
async function readKeychain(service, account) {
  if (process.platform !== "darwin")
    return { status: "missing" };
  if (promptedServices.has(service))
    return { status: "locked" };
  const child = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", service, ...account ? ["-a", account] : [], "-w"], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill();
  }, COMMAND_TIMEOUT_MS);
  try {
    const output = await readCapped(child.stdout);
    if (output === null)
      child.kill();
    const code = await child.exited;
    clearTimeout(timer);
    if (output === null)
      return { status: "missing" };
    if (code === 0 && output.trim())
      return { status: "found", value: output.trim() };
    if (code === 44 && !timedOut)
      return { status: "missing" };
    if (code === 36 && !timedOut) {
      const gui = await readKeychainInLoginSession(service, account, COMMAND_TIMEOUT_MS);
      if (gui !== null)
        return { status: "found", value: gui };
    }
    if (timedOut)
      promptedServices.add(service);
    return { status: "locked" };
  } catch {
    return { status: "missing" };
  } finally {
    clearTimeout(timer);
  }
}
async function runCommand(argv, timeoutMs = COMMAND_TIMEOUT_MS) {
  const bin = resolveBinary(argv[0]);
  if (!bin)
    return null;
  try {
    const child = Bun.spawn([bin, ...argv.slice(1)], { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const timer = setTimeout(() => child.kill(), timeoutMs);
    try {
      const output = await readCapped(child.stdout);
      if (output === null)
        child.kill();
      const code = await child.exited;
      return code === 0 && output !== null ? output.trim() : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}
async function fromKeychain(service, accounts, parse) {
  if (process.platform !== "darwin")
    return null;
  for (const account of accounts) {
    const found = await readKeychain(service, account);
    if (found.status === "locked")
      return "locked";
    if (found.status === "found") {
      const signIn = parse(found.value);
      if (signIn)
        return signIn;
    }
  }
  return null;
}
function keychainFound(result, source, account = null) {
  if (result === null)
    return [];
  return [result === "locked" ? { source, locked: true, account } : { ...result, account: result.account ?? account, source }];
}
function keychainOrFile(keychain, file, source, account = null) {
  const item = keychain && keychain !== "locked" ? keychain : null;
  const fileIsLater = file != null && item != null && file.expiresAt != null && item.expiresAt != null && file.expiresAt > item.expiresAt;
  if (item && !fileIsLater)
    return keychainFound(item, source, account);
  return file ? [{ ...file, account: file.account ?? account, source }] : keychainFound(keychain, source, account);
}
function unlockedSignIns(found) {
  const now = Date.now();
  const valid = found.filter((item) => !("locked" in item) && Boolean(item.token));
  return valid.sort((a, b) => {
    const aExpired = a.expiresAt !== null && a.expiresAt <= now ? 1 : 0;
    const bExpired = b.expiresAt !== null && b.expiresAt <= now ? 1 : 0;
    return aExpired - bExpired;
  });
}
function claudeAccount(path) {
  const oauth = record(record(parseJson(readText(path)))["oauthAccount"]);
  const id = text(oauth["accountUuid"]);
  return id ? { id, label: text(oauth["emailAddress"]), org: text(oauth["organizationUuid"]) } : null;
}
var CLAUDE_CODE_VERSION = "2.1.332";
var VERSION = /^\d+\.\d+\.\d+$/;
function claudeCodeVersion() {
  const bin = resolveBinary("claude");
  if (!bin)
    return CLAUDE_CODE_VERSION;
  try {
    const real = realpathSync(bin);
    for (const name of [basename2(real), basename2(dirname3(real))]) {
      if (VERSION.test(name))
        return name;
    }
    const version = text(record(parseJson(readText(join3(dirname3(real), "package.json"))))["version"]);
    if (version && VERSION.test(version))
      return version;
  } catch {}
  return CLAUDE_CODE_VERSION;
}
function claudeSignIn(source) {
  const oauth = record(record(parseJson(source))["claudeAiOauth"]);
  const token = text(oauth["accessToken"]);
  return token ? { token, expiresAt: number(oauth["expiresAt"]), plan: text(oauth["subscriptionType"]) } : null;
}
async function getClaudeSignIns() {
  const home = homedir3();
  const user = process.env["USER"];
  const homes = [{ source: "default", service: "Claude Code-credentials", dir: join3(home, ".claude"), config: join3(home, ".claude.json") }];
  const extraDirs = [process.env["CLAUDE_CONFIG_DIR"], ...siblingDirs(home, ".claude-")].filter((d) => Boolean(d));
  for (const dir of new Set(extraDirs)) {
    const hash = createHash2("sha256").update(dir).digest("hex").slice(0, 8);
    homes.push({ source: dir, service: `Claude Code-credentials-${hash}`, dir, config: join3(dir, ".claude.json") });
  }
  const found = await Promise.all(homes.map(async (h) => {
    const account = claudeAccount(h.config);
    const file = claudeSignIn(readText(join3(h.dir, ".credentials.json")));
    const keychain = await fromKeychain(h.service, user ? [user, undefined] : [undefined], claudeSignIn);
    return keychainOrFile(keychain, file, h.source, account);
  }));
  return unlockedSignIns(found.flat());
}
function codexSignIn(source) {
  const tokens = record(record(parseJson(source))["tokens"]);
  const token = text(tokens["access_token"]);
  if (!token)
    return null;
  const claims = jwtClaims(token);
  const auth = record(claims["https://api.openai.com/auth"]);
  const workspace = text(tokens["account_id"]) ?? text(auth["chatgpt_account_id"]);
  const email = text(record(claims["https://api.openai.com/profile"])["email"]) ?? text(jwtClaims(text(tokens["id_token"]) ?? "")["email"]);
  const user = text(auth["chatgpt_user_id"]) ?? text(auth["user_id"]);
  const id = text(auth["chatgpt_account_user_id"]) ?? (user || workspace ? [user, workspace].filter(Boolean).join("__") : email);
  return {
    token,
    expiresAt: jwtExpiry(token),
    plan: text(auth["chatgpt_plan_type"]),
    chatgptAccount: workspace,
    account: id ? { id, label: email } : null
  };
}
async function getCodexSignIns() {
  const home = homedir3();
  const homes = [
    process.env["CODEX_HOME"],
    join3(home, ".config", "codex"),
    join3(home, ".codex"),
    ...siblingDirs(home, ".codex-")
  ];
  const found = [];
  for (const dir of new Set(homes.filter((d) => Boolean(d)))) {
    const signIn = codexSignIn(readText(join3(dir, "auth.json")));
    if (signIn)
      found.push({ ...signIn, source: dir });
  }
  if (found.length > 0)
    return unlockedSignIns(found);
  return unlockedSignIns(keychainFound(await fromKeychain("Codex Auth", [undefined], codexSignIn), "keychain"));
}
function antigravitySignIn(value) {
  if (value === null)
    return null;
  const encoded = value.startsWith("go-keyring-base64:") ? Buffer.from(value.slice("go-keyring-base64:".length), "base64").toString("utf8") : value;
  const root = record(parseJson(encoded));
  const token = record(root["token"]);
  const access = text(token["access_token"]);
  if (!access)
    return null;
  const idToken = text(root["id_token"]);
  const claims = idToken ? jwtClaims(idToken) : {};
  const email = text(claims["email"]);
  const sub = text(claims["sub"]);
  const account = sub || email ? { id: sub ?? email, label: email } : null;
  return { token: access, expiresAt: epochMs(token["expiry"]), account };
}
async function getAntigravitySignIns() {
  const home = homedir3();
  const dir = process.env["ANTIGRAVITY_APP_DATA_DIR"] || join3(home, ".gemini", "antigravity-cli");
  const file = antigravitySignIn(readText(join3(dir, "antigravity-oauth-token")));
  const keychain = await fromKeychain("gemini", ["antigravity"], antigravitySignIn);
  return unlockedSignIns(keychainOrFile(keychain, file, "keychain"));
}
function cursorDatabase(home) {
  return process.platform === "darwin" ? join3(home, "Library", "Application Support", "Cursor", "User", "globalStorage", "state.vscdb") : join3(process.env["XDG_CONFIG_HOME"] || join3(home, ".config"), "Cursor", "User", "globalStorage", "state.vscdb");
}
function cursorAccount(token, email) {
  const id = text(jwtClaims(token)["sub"]);
  return id ? { id, label: email } : null;
}
function cursorAppSignIn(path) {
  if (!existsSync2(path))
    return null;
  let db;
  try {
    db = new Database2(path, { readonly: true });
    const value = (key) => text(db.query("SELECT value FROM ItemTable WHERE key = ? AND length(value) <= ?").get(key, MAX_READ_BYTES)?.value);
    const token = value("cursorAuth/accessToken");
    return token ? {
      token,
      expiresAt: jwtExpiry(token),
      plan: value("cursorAuth/stripeMembershipType"),
      account: cursorAccount(token, value("cursorAuth/cachedEmail"))
    } : null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
async function fetchCursorProviders() {
  const home = homedir3();
  const app = cursorAppSignIn(cursorDatabase(home));
  const cliEmail = text(record(record(parseJson(readText(join3(home, ".cursor", "cli-config.json"))))["authInfo"])["email"]);
  const cli = await fromKeychain("cursor-access-token", [undefined], (value) => {
    const token = text(value);
    return token ? { token, expiresAt: jwtExpiry(token), account: cursorAccount(token, cliEmail) } : null;
  });
  let found;
  if (!app)
    found = keychainFound(cli, "cli");
  else if (!cli || cli === "locked")
    found = [{ ...app, source: "app" }];
  else if (app.account?.id !== cli.account?.id)
    found = [{ ...app, source: "app" }, { ...cli, source: "cli" }];
  else {
    found = (cli.expiresAt ?? 0) > (app.expiresAt ?? 0) ? [{ ...cli, plan: app.plan ?? null, account: app.account, source: "cli" }] : [{ ...app, source: "app" }];
  }
  const results = [];
  for (const item of unlockedSignIns(found)) {
    if (item.expiresAt !== null && item.expiresAt <= Date.now()) {
      results.push({
        id: "cursor",
        account: item.account?.label ?? "",
        plan: item.plan ?? null,
        windows: [],
        problem: "expired"
      });
      continue;
    }
    try {
      const res = await fetch("https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage", {
        method: "POST",
        headers: {
          authorization: `Bearer ${item.token}`,
          "content-type": "application/json",
          "connect-protocol-version": "1",
          "user-agent": USER_AGENT
        },
        body: "{}",
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      });
      if (res.status === 401 || res.status === 403) {
        results.push({ id: "cursor", account: item.account?.label ?? "", plan: item.plan ?? null, windows: [], problem: "expired" });
        continue;
      }
      if (!res.ok)
        continue;
      const body = record(await res.json());
      const plan = record(body["planUsage"]);
      const limit = number(plan["limit"]);
      const remaining = number(plan["remaining"]);
      const used = number(plan["totalPercentUsed"]) ?? (limit && remaining !== null ? (limit - remaining) / limit * 100 : null);
      const resetsAt = isoTime(body["billingCycleEnd"]);
      const windows = [
        [used, null],
        [number(plan["autoPercentUsed"]), "Cursor models"],
        [number(plan["apiPercentUsed"]), "Other models"]
      ].filter((entry) => entry[0] !== null).map(([share, scope]) => ({ kind: "month", scope, used_percent: percent(share), resets_at: resetsAt }));
      const onDemandLimit = number(plan["onDemandLimit"]);
      const onDemandUsed = number(plan["onDemandUsed"]);
      const bonusCredits = number(body["bonusCredits"]) ?? number(body["credits"]);
      let credits = null;
      if (onDemandLimit !== null && onDemandLimit > 0) {
        const usedPct = onDemandUsed !== null ? percent(onDemandUsed / onDemandLimit * 100) : null;
        credits = {
          label: "Extra usage",
          balance: onDemandUsed !== null ? `$${(onDemandUsed / 100).toFixed(2)} / $${(onDemandLimit / 100).toFixed(2)}` : `$${(onDemandLimit / 100).toFixed(2)}`,
          used_percent: usedPct
        };
      } else if (bonusCredits !== null && bonusCredits > 0) {
        credits = { label: "Credits", balance: `${bonusCredits} credits`, used_percent: null };
      }
      results.push({
        id: "cursor",
        account: item.account?.label ?? "",
        plan: item.plan ?? null,
        windows,
        credits,
        problem: null
      });
    } catch {}
  }
  return results;
}
function copilotFileTokens(source) {
  return Object.entries(record(parseJson(source))).flatMap(([host, entry]) => {
    const token = host.startsWith("github.com") ? text(record(entry)["oauth_token"]) : null;
    return token ? [{ token, login: text(record(entry)["user"]), editor: true }] : [];
  });
}
async function ghTokens() {
  const rawStatus = await runCommand(["gh", "auth", "status", "--hostname", "github.com", "--json", "hosts"], 2500);
  const accounts = record(record(parseJson(rawStatus))["hosts"])["github.com"];
  if (!Array.isArray(accounts)) {
    const token = text(await runCommand(["gh", "auth", "token", "--hostname", "github.com"], 2000));
    return token ? [{ token, login: null, editor: false }] : [];
  }
  const tokens = await Promise.all(accounts.map(async (entry) => {
    const account = record(entry);
    const login = text(account["login"]);
    if (!login || account["state"] !== "success")
      return null;
    const fromEnv = ["GH_TOKEN", "GITHUB_TOKEN"].includes(text(account["tokenSource"]) ?? "");
    const token = text(await runCommand(["gh", "auth", "token", "--hostname", "github.com", ...fromEnv ? [] : ["--user", login]], 2000));
    return token ? { token, login, editor: false } : null;
  }));
  return tokens.filter((t) => t !== null);
}
function copilotWindow(value, scope, resetsAt) {
  const quota = record(value);
  const entitlement = number(quota["entitlement"]);
  const left = number(quota["percent_remaining"]);
  if (quota["unlimited"] === true || entitlement === null || entitlement <= 0 || left === null)
    return null;
  return { kind: "month", scope, used_percent: percent(100 - left), resets_at: resetsAt };
}
async function fetchCopilotProviders() {
  const home = homedir3();
  const dir = join3(process.env["XDG_CONFIG_HOME"] || join3(home, ".config"), "github-copilot");
  const tokens = [
    ...copilotFileTokens(readText(join3(dir, "apps.json"))),
    ...copilotFileTokens(readText(join3(dir, "hosts.json"))),
    ...await ghTokens()
  ];
  if (tokens.length === 0)
    return [];
  const editorAccounts = tokens.flatMap(({ login, editor }) => editor && login ? [login.toLowerCase()] : []);
  const accounts = new Map;
  const seen = new Set;
  let unknown = 0;
  for (const { token, login, editor } of tokens) {
    if (seen.has(token))
      continue;
    seen.add(token);
    const id = login?.toLowerCase() ?? `#${++unknown}`;
    const acc = accounts.get(id) ?? { login, tokens: [], editor: false };
    acc.tokens.push(token);
    acc.editor ||= editor;
    accounts.set(id, acc);
  }
  const results = [];
  for (const [, { login, tokens: accountTokens, editor }] of accounts) {
    let body = null;
    let expired = false;
    for (const token of accountTokens) {
      try {
        const res = await fetch("https://api.github.com/copilot_internal/user", {
          headers: {
            authorization: `token ${token}`,
            accept: "application/json",
            "user-agent": "GitHubCopilotChat/0.26.7",
            "editor-version": "vscode/1.96.2",
            "editor-plugin-version": "copilot-chat/0.26.7",
            "x-github-api-version": "2025-04-01"
          },
          signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
        });
        if (res.status === 404)
          continue;
        if (res.status === 401 || res.status === 403) {
          expired = true;
          continue;
        }
        if (!res.ok)
          break;
        body = record(await res.json());
        break;
      } catch {}
    }
    if (!body) {
      if (expired && editor) {
        results.push({ id: "copilot", account: login ?? "", plan: null, windows: [], problem: "expired" });
      }
      continue;
    }
    const resetsAt = isoTime(body["quota_reset_date"]);
    const snapshots = record(body["quota_snapshots"]);
    const windows = [
      copilotWindow(snapshots["premium_interactions"], "Premium", resetsAt),
      copilotWindow(snapshots["chat"], "Chat", resetsAt),
      copilotWindow(snapshots["completions"], "Completions", resetsAt)
    ].filter((w) => w !== null);
    const left = record(body["limited_user_quotas"]);
    const monthly = record(body["monthly_quotas"]);
    for (const [key, scope] of [
      ["chat", "Chat"],
      ["completions", "Completions"]
    ]) {
      const total = number(monthly[key]);
      const remaining = number(left[key]);
      if (total && total > 0 && remaining !== null && !windows.some((w) => w.scope === scope)) {
        windows.push({
          kind: "month",
          scope,
          used_percent: percent((total - remaining) / total * 100),
          resets_at: isoTime(body["limited_user_reset_date"]) ?? resetsAt
        });
      }
    }
    const plan = text(body["access_type_sku"])?.includes("free") ? "free" : text(body["copilot_plan"]);
    const resolvedLogin = text(body["login"]) ?? login;
    const isEditorAccount = resolvedLogin !== null && editorAccounts.includes(resolvedLogin.toLowerCase());
    if (plan === "free" && !editor && !isEditorAccount)
      continue;
    results.push({
      id: "copilot",
      account: resolvedLogin ?? "",
      plan,
      windows,
      problem: null
    });
  }
  return results;
}
var GROK_PERIOD_KINDS = {
  USAGE_PERIOD_TYPE_DAILY: "day",
  USAGE_PERIOD_TYPE_WEEKLY: "week",
  USAGE_PERIOD_TYPE_MONTHLY: "month"
};
async function fetchGrokProviders() {
  const home = homedir3();
  const entries = Object.entries(record(parseJson(readText(join3(home, ".grok", "auth.json")))));
  if (entries.length === 0)
    return [];
  const results = [];
  for (const [, raw] of entries) {
    const val = record(raw);
    const token = text(val["key"]);
    if (!token)
      continue;
    const email = text(val["email"]) ?? "";
    const exp = epochMs(val["expires_at"] ?? val["expires"]);
    if (exp !== null && exp <= Date.now()) {
      results.push({ id: "grok", account: email, plan: null, windows: [], problem: "expired" });
      continue;
    }
    try {
      const res = await fetch("https://cli-chat-proxy.grok.com/v1/billing?format=credits", {
        headers: {
          authorization: `Bearer ${token}`,
          "x-xai-token-auth": "xai-grok-cli",
          accept: "application/json",
          "user-agent": USER_AGENT
        },
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
      });
      if (res.status === 401 || res.status === 403) {
        results.push({ id: "grok", account: email, plan: null, windows: [], problem: "expired" });
        continue;
      }
      if (!res.ok)
        continue;
      const body = record(await res.json());
      const config = record(body["config"]);
      const period = record(config["currentPeriod"]);
      const stated = number(config["creditUsagePercent"]);
      const knownKind = GROK_PERIOD_KINDS[text(period["type"]) ?? ""];
      if (stated === null && knownKind === undefined)
        continue;
      const start = epochMs(period["start"]);
      const end = epochMs(period["end"]);
      const kind = knownKind ?? kindOf(start !== null && end !== null ? (end - start) / 1000 : null, "month");
      results.push({
        id: "grok",
        account: email,
        plan: null,
        windows: [{ kind, scope: null, used_percent: percent(stated ?? 0), resets_at: isoTime(period["end"]) }],
        problem: null
      });
    } catch {}
  }
  return results;
}
async function fetchOpencodeProviders() {
  const home = homedir3();
  const dir = join3(process.env["XDG_DATA_HOME"] || join3(home, ".local", "share"), "opencode");
  const root = record(parseJson(readText(join3(dir, "auth.json"))));
  let token = null;
  for (const provider of ["opencode-go", "opencode"]) {
    const entry = record(root[provider]);
    if (entry["type"] === "api") {
      token = text(entry["key"]);
      if (token)
        break;
    }
  }
  if (!token)
    token = text(process.env["OPENCODE_API_KEY"]);
  if (!token)
    return [];
  try {
    const res = await fetch("https://opencode.ai/zen/go/v1/usage", {
      headers: { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
    });
    if (res.status === 403 || !res.ok)
      return [];
    const body = record(await res.json());
    const usage = record(body["usage"]);
    const windows = [];
    for (const [key, kind] of [
      ["rolling", "session"],
      ["weekly", "week"],
      ["monthly", "month"]
    ]) {
      const w = record(usage[key]);
      const p = number(w["percent"]);
      if (p !== null) {
        windows.push({ kind, scope: null, used_percent: percent(p), resets_at: isoTime(w["resetsAt"]) });
      }
    }
    return [{ id: "opencode", account: "", plan: text(body["plan"]) ?? "Go", windows, problem: null }];
  } catch {
    return [];
  }
}
function piAgentDir(env = process.env, home = homedir3()) {
  return env["PI_CODING_AGENT_DIR"] || join3(home, ".pi", "agent");
}
function openRouterKey(env = process.env, home = homedir3()) {
  const entry = record(record(parseJson(readText(join3(piAgentDir(env, home), "auth.json"))))["openrouter"]);
  const saved = entry["type"] === "api_key" ? text(entry["key"]) : null;
  if (saved && !saved.startsWith("!")) {
    const name = saved.replace(/^\$/, "");
    const resolved = /^[A-Z_][A-Z0-9_]*$/.test(name) ? text(env[name]) : saved;
    if (resolved)
      return resolved;
  }
  return text(env["OPENROUTER_API_KEY"]);
}
var dollars = (value) => `$${value.toFixed(2)}`;
function nextUtcMidnight(now) {
  const day = new Date(now);
  return new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() + 1)).toISOString();
}
function openRouterProvider(body, now = Date.now()) {
  const data = record(record(body)["data"]);
  const free = record(data["free_model_daily_requests"]);
  const limit = number(free["limit"]);
  const used = number(free["used"]) ?? (limit !== null ? limit - (number(free["remaining"]) ?? limit) : null);
  if (limit === null || limit <= 0 || used === null)
    return null;
  const plan = limit >= 1000 ? `${String(limit).replace(/\B(?=(\d{3})+$)/g, ",")} free requests/day` : `${limit} free requests/day (1,000 after $10 of credits)`;
  let credits = null;
  const cap = number(data["limit"]);
  if (cap !== null && cap > 0) {
    const left = Math.max(0, number(data["limit_remaining"]) ?? cap);
    const reset = text(data["limit_reset"]);
    credits = {
      label: reset ? `Key spend limit (${reset})` : "Key spend limit",
      balance: `${dollars(left)} of ${dollars(cap)} left`,
      used_percent: percent((cap - left) / cap * 100)
    };
  } else {
    const month = number(data["usage_monthly"]);
    if (month !== null && month > 0)
      credits = { label: "Paid usage this month", balance: dollars(month), used_percent: null };
  }
  return {
    id: "openrouter",
    account: "",
    plan,
    windows: [{ kind: "day", scope: "free models", used_percent: percent(used / limit * 100), resets_at: nextUtcMidnight(now) }],
    credits,
    problem: null
  };
}
async function fetchOpenRouterProviders() {
  const key = openRouterKey();
  if (!key)
    return [];
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { authorization: `Bearer ${key}`, accept: "application/json", "user-agent": USER_AGENT },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS)
    });
    if (res.status === 401 || res.status === 403) {
      return [{ id: "openrouter", account: "", plan: null, windows: [], problem: "expired" }];
    }
    if (!res.ok)
      return [];
    const provider = openRouterProvider(await res.json());
    return provider ? [provider] : [];
  } catch {
    return [];
  }
}
function nvidiaRoutes(env = process.env, home = homedir3()) {
  const routes = new Set(["nvidia", "nvidia-nim"]);
  const providers = record(record(parseJson(readText(join3(piAgentDir(env, home), "models.json"))))["providers"]);
  for (const [name, entry] of Object.entries(providers)) {
    const url = text(record(entry)["baseUrl"]);
    try {
      if (url && /(^|\.)nvidia\.com$/.test(new URL(url).hostname))
        routes.add(name);
    } catch {}
  }
  return [...routes];
}
function compact(value) {
  for (const [size, unit] of [[1e9, "B"], [1e6, "M"], [1000, "K"]]) {
    if (value >= size)
      return `${(value / size).toFixed(value >= size * 100 ? 0 : 1).replace(/\.0$/, "")}${unit}`;
  }
  return String(value);
}
var plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
function nvidiaProvider(today, week) {
  if (!week)
    return null;
  const notes = [{ label: "Limit", value: "requests per minute (not published)" }];
  if (today) {
    notes.push({ label: "Today", value: `${plural(today.requests, "request")} \xB7 ${compact(today.input)} in \xB7 ${compact(today.output)} out` });
    if (today.cacheRead > 0)
      notes.push({ label: "Cached input today", value: compact(today.cacheRead) });
    notes.push({ label: "Busiest minute today", value: plural(today.busiestMinute, "request") });
    if (today.rateLimited > 0)
      notes.push({ label: "Rate-limited today", value: plural(today.rateLimited, "time") });
  } else {
    notes.push({ label: "Today", value: "no requests yet" });
  }
  if (week.rateLimited > (today?.rateLimited ?? 0)) {
    notes.push({ label: "Rate-limited in 7 days", value: plural(week.rateLimited, "time") });
  }
  return { id: "nvidia", account: "", plan: "Free, no daily cap", windows: [], notes, problem: null };
}
function fetchNvidiaProviders(now = Date.now()) {
  const routes = nvidiaRoutes();
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const provider = nvidiaProvider(routeActivity("pi", routes, midnight.getTime()), routeActivity("pi", routes, now - 7 * 86400000));
  return provider ? [provider] : [];
}
async function fetchOtherProviders() {
  const [cursor, copilot, grok, opencode, openrouter] = await Promise.all([
    fetchCursorProviders(),
    fetchCopilotProviders(),
    fetchGrokProviders(),
    fetchOpencodeProviders(),
    fetchOpenRouterProviders()
  ]);
  return [...cursor, ...copilot, ...grok, ...opencode, ...openrouter, ...fetchNvidiaProviders()];
}

// src/refresh-policy.ts
var ACTIVE_IDLE_THRESHOLD_MS = 15 * 60000;
var COOLING_IDLE_THRESHOLD_MS = 2 * 3600000;
var ACTIVE_POLL_INTERVAL_MS = 3 * 60000;
var COOLING_POLL_INTERVAL_MS = 15 * 60000;
var DORMANT_POLL_INTERVAL_MS = 60 * 60000;
var TOKEN_EXPIRY_SKEW_MS = 60000;
var validTime = (value) => typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
function providerTtl(lastActivityAt, now = Date.now()) {
  const at = validTime(lastActivityAt);
  if (!at)
    return COOLING_POLL_INTERVAL_MS;
  const idleMs = Math.max(0, now - at);
  if (idleMs < ACTIVE_IDLE_THRESHOLD_MS)
    return ACTIVE_POLL_INTERVAL_MS;
  if (idleMs < COOLING_IDLE_THRESHOLD_MS)
    return COOLING_POLL_INTERVAL_MS;
  return DORMANT_POLL_INTERVAL_MS;
}
function othersTtl(lastGeneralActivityAt, now = Date.now()) {
  const at = validTime(lastGeneralActivityAt);
  if (!at)
    return COOLING_POLL_INTERVAL_MS;
  const idleMs = Math.max(0, now - at);
  return idleMs < COOLING_IDLE_THRESHOLD_MS ? COOLING_POLL_INTERVAL_MS : DORMANT_POLL_INTERVAL_MS;
}
function hasPassedReset(resetsAt, lastCheckAt, now) {
  if (!resetsAt?.length || lastCheckAt <= 0)
    return false;
  for (const iso of resetsAt) {
    if (!iso)
      continue;
    const t = Date.parse(iso);
    if (Number.isFinite(t) && t > 0 && t > lastCheckAt && now >= t) {
      return true;
    }
  }
  return false;
}
function isTokenExpired(expiresAt, now = Date.now()) {
  const exp = validTime(expiresAt);
  return exp > 0 && exp <= now - TOKEN_EXPIRY_SKEW_MS;
}
function shouldRefreshProvider(input) {
  const now = input.now ?? Date.now();
  const cooldown = validTime(input.cooldownUntil);
  if (cooldown > 0 && now < cooldown)
    return false;
  if (input.force)
    return true;
  const lastCheck = Math.max(validTime(input.lastReadAt), validTime(input.lastAttemptAt));
  if (lastCheck === 0)
    return true;
  if (hasPassedReset(input.resetsAt, lastCheck, now))
    return true;
  const ttl = input.ttl ?? providerTtl(input.lastActivityAt, now);
  return now - lastCheck >= ttl;
}
function planProviderRefreshes(report, options) {
  const now = options.now ?? Date.now();
  const force = Boolean(options.force);
  const activity = options.activity;
  const claudeTtl = providerTtl(activity["claude"], now);
  const codexTtl = providerTtl(activity["codex"], now);
  const agyTtl = providerTtl(activity["antigravity"], now);
  const generalActivity = Object.values(activity).reduce((max, t) => Math.max(max, validTime(t)), 0);
  const secondaryTtl = othersTtl(generalActivity > 0 ? generalActivity : undefined, now);
  const claude = shouldRefreshProvider({
    lastReadAt: report?.read_at?.["claude"],
    lastAttemptAt: report?.attempted_at?.["claude"],
    lastActivityAt: activity["claude"],
    resetsAt: report?.claude?.windows?.map((w) => w.resets_at),
    cooldownUntil: options.claudeUntil,
    ttl: claudeTtl,
    now,
    force
  });
  const codex = shouldRefreshProvider({
    lastReadAt: report?.read_at?.["codex"],
    lastAttemptAt: report?.attempted_at?.["codex"],
    lastActivityAt: activity["codex"],
    resetsAt: report?.codex?.windows?.map((w) => w.resets_at),
    ttl: codexTtl,
    now,
    force
  });
  const antigravity = shouldRefreshProvider({
    lastReadAt: report?.read_at?.["antigravity"],
    lastAttemptAt: report?.attempted_at?.["antigravity"],
    lastActivityAt: activity["antigravity"],
    resetsAt: report?.antigravity?.groups?.flatMap((g) => g.buckets.map((b) => b.resets_at)),
    ttl: agyTtl,
    now,
    force
  });
  const othersLastRead = report?.others?.length ? Math.min(...report.others.map((p) => validTime(report.read_at?.[p.id]))) : undefined;
  const others = shouldRefreshProvider({
    lastReadAt: othersLastRead && othersLastRead > 0 ? othersLastRead : undefined,
    lastAttemptAt: report?.attempted_at?.["others"],
    resetsAt: report?.others?.flatMap((p) => p.windows.map((w) => w.resets_at)),
    ttl: secondaryTtl,
    now,
    force
  });
  const ttls = {
    claude: claudeTtl,
    codex: codexTtl,
    antigravity: agyTtl,
    others: secondaryTtl
  };
  for (const provider of report?.others ?? []) {
    ttls[provider.id] = secondaryTtl;
  }
  return {
    claude,
    codex,
    antigravity,
    others,
    any: claude || codex || antigravity || others,
    ttls
  };
}

// src/fetcher.ts
var CACHE_DIR = process.env["HERDR_USAGE_CACHE_DIR"] ?? (process.env["XDG_CACHE_HOME"] ? join4(process.env["XDG_CACHE_HOME"], "herdr-usage-monitor") : join4(homedir4(), ".cache", "herdr-usage-monitor"));
async function getRateLimitsAsync(cacheDir = CACHE_DIR) {
  try {
    const file = Bun.file(join4(cacheDir, "rate-limits.json"));
    if (await file.exists()) {
      return JSON.parse(await file.text());
    }
  } catch {}
  return {};
}
function agyReset(value) {
  if (typeof value !== "string")
    return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > 0 ? value : null;
}
function money(minor, currency, decimals = 2) {
  const symbol = currency === "GBP" ? "\xA3" : currency === "EUR" ? "\u20AC" : currency === "USD" ? "$" : `${currency} `;
  return `${symbol}${(minor / Math.pow(10, decimals)).toFixed(decimals)}`;
}
var isoTime2 = (value) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
function claudeLimitResets(body, now = Date.now()) {
  const grants = Array.isArray(body?.cedar_ember?.grants) ? body.cedar_ember.grants : [];
  return grants.filter((g) => typeof g?.resets_left === "number" && g.resets_left > 0).map((g) => ({
    id: String(g.id ?? ""),
    label: typeof g.label === "string" && g.label.trim() ? g.label.trim() : g.type === "full" ? "Full limit reset" : "Limit reset",
    left: g.resets_left,
    total: typeof g.resets_total === "number" ? Math.max(g.resets_total, g.resets_left) : g.resets_left,
    expires_at: isoTime2(g.ends_at),
    usable_now: g.usable_now !== false,
    paused: g.paused === true,
    needs_limit: g.use_requires_limit === true
  })).filter((r) => !r.expires_at || Date.parse(r.expires_at) > now).sort((a, b) => (a.expires_at ? Date.parse(a.expires_at) : Infinity) - (b.expires_at ? Date.parse(b.expires_at) : Infinity));
}
function claudeCredits(body, now = Date.now()) {
  if (typeof body?.amount !== "number")
    return null;
  const total = body.balance?.money;
  const currency = total?.currency ?? body.currency ?? "USD";
  const decimals = typeof total?.exponent === "number" ? total.exponent : 2;
  const amount = typeof total?.amount_minor === "number" ? total.amount_minor : body.amount;
  const tranches = [
    ...Array.isArray(body.tranches) ? body.tranches : [],
    ...Array.isArray(body.promo_tranches) ? body.promo_tranches : []
  ];
  const expiring = tranches.map((t) => ({ t, expires: isoTime2(t?.shown_expires_at) ?? isoTime2(t?.expires_at) })).filter(({ t, expires }) => typeof t?.remaining_amount_minor_units === "number" && t.remaining_amount_minor_units > 0 && expires && Date.parse(expires) > now).sort((a, b) => Date.parse(a.expires) - Date.parse(b.expires)).map(({ t, expires }) => ({
    amount: money(t.remaining_amount_minor_units, t.currency ?? currency, decimals),
    expires_at: expires,
    ...typeof t.name === "string" && t.name.trim() ? { name: t.name.trim() } : {}
  }));
  if (amount <= 0 && expiring.length === 0)
    return null;
  return { balance: money(amount, currency, decimals), expiring };
}
var CREDITS_MAX_AGE_MS = 15 * 60000;
function recentCredits(previous, account, now = Date.now()) {
  if (previous?.account !== account || previous.credits === undefined)
    return;
  const at = previous.credits_read_at;
  return typeof at === "number" && now - at < CREDITS_MAX_AGE_MS ? { credits: previous.credits, read_at: at } : undefined;
}
function saveRateLimits(state, cacheDir = CACHE_DIR) {
  try {
    mkdirSync2(cacheDir, { recursive: true });
    writeFileSync2(join4(cacheDir, "rate-limits.json"), JSON.stringify(state));
  } catch {}
}
async function readCacheFile(path, maxAgeMs, now = Date.now(), allowLegacyTmp = true) {
  try {
    let file = Bun.file(path);
    if (allowLegacyTmp && !await file.exists()) {
      const legacyPath = join4("/tmp", basename3(path));
      const legacyFile = Bun.file(legacyPath);
      if (await legacyFile.exists()) {
        file = legacyFile;
      }
    }
    if (await file.exists()) {
      const data = JSON.parse(await file.text());
      if (now - (data.timestamp || 0) < maxAgeMs) {
        return data;
      }
    }
  } catch {}
  return null;
}
async function getCachedReport(maxAgeMs = 300000, options) {
  const dir = options?.cacheDir ?? CACHE_DIR;
  const now = options?.now ?? Date.now();
  const allowLegacyTmp = !options?.cacheDir;
  const complete = await readCacheFile(join4(dir, "herdr-usage-cache.json"), maxAgeMs, now, allowLegacyTmp);
  if (!options?.allowPartial) {
    return complete && !complete.partial ? complete : null;
  }
  const partial = await readCacheFile(join4(dir, "herdr-usage-fast-cache.json"), maxAgeMs, now, allowLegacyTmp);
  if (complete && partial) {
    return complete.timestamp >= partial.timestamp ? complete : partial;
  }
  return complete ?? partial;
}
function saveCachedReport(report, cacheDir = CACHE_DIR) {
  try {
    mkdirSync2(cacheDir, { recursive: true });
    writeFileSync2(join4(cacheDir, "herdr-usage-cache.json"), JSON.stringify(report));
  } catch {}
}
async function fetchDetailedReport(options = {}) {
  const cacheDir = options.cacheDir ?? CACHE_DIR;
  const clock = () => options.now ?? Date.now();
  const now = clock();
  const force = Boolean(options.force);
  const activity = options.activity ?? latestModelActivity();
  const fetchFn = options.deps?.fetch ?? fetch;
  const claudeSignInsFn = options.deps?.getClaudeSignIns ?? getClaudeSignIns;
  const codexSignInsFn = options.deps?.getCodexSignIns ?? getCodexSignIns;
  const agySignInsFn = options.deps?.getAntigravitySignIns ?? getAntigravitySignIns;
  const otherProvidersFn = options.deps?.fetchOtherProviders ?? fetchOtherProviders;
  const resolveBinaryFn = options.deps?.resolveBinary ?? resolveBinary;
  const [limits, prevAny, prevComplete] = await Promise.all([
    getRateLimitsAsync(cacheDir),
    getCachedReport(24 * 3600000, { allowPartial: true, now, cacheDir }),
    getCachedReport(24 * 3600000, { now, cacheDir })
  ]);
  const plan = planProviderRefreshes(prevAny, {
    activity,
    claudeUntil: limits.claudeUntil,
    now,
    force
  });
  const report = {
    timestamp: now,
    others: []
  };
  const readAt = {};
  const attemptedAt = { ...prevComplete?.attempted_at ?? prevAny?.attempted_at };
  const claudePromise = (async () => {
    if (!plan.claude)
      return;
    attemptedAt.claude = now;
    const claudeSignIns = await claudeSignInsFn().catch(() => []);
    const s = claudeSignIns[0];
    if (!s)
      return;
    if (!force && isTokenExpired(s.expiresAt, now))
      return;
    const headers = {
      authorization: `Bearer ${s.token}`,
      accept: "application/json",
      "anthropic-beta": "oauth-2025-04-20",
      "user-agent": `claude-cli/${claudeCodeVersion()} (external, cli)`
    };
    const account = s.account?.label ?? "default";
    const previous = prevAny?.claude;
    const recent = recentCredits(previous, account, now);
    const org = s.account?.org;
    const creditsPromise = recent || !org ? Promise.resolve(recent) : fetchFn(`https://api.anthropic.com/api/oauth/organizations/${encodeURIComponent(org)}/prepaid/credits`, {
      headers,
      signal: AbortSignal.timeout(3500)
    }).then(async (r) => r.ok ? { credits: claudeCredits(await r.json(), clock()), read_at: clock() } : undefined).catch(() => {
      return;
    });
    const res = await fetchFn("https://api.anthropic.com/api/oauth/usage?cedar_ember=1", {
      headers,
      signal: AbortSignal.timeout(3500)
    }).catch(() => null);
    if (!res)
      return;
    if (res.status === 429) {
      const retryHeader = res.headers.get("retry-after");
      const retrySec = retryHeader ? parseInt(retryHeader, 10) : NaN;
      const cooldownMs = Number.isFinite(retrySec) && retrySec > 0 ? retrySec * 1000 : 300000;
      saveRateLimits({ ...limits, claudeUntil: clock() + cooldownMs }, cacheDir);
      return;
    }
    if (!res.ok)
      return;
    if (limits.claudeUntil) {
      delete limits.claudeUntil;
      saveRateLimits(limits, cacheDir);
    }
    const body = await res.json();
    const windows = [];
    if (body.five_hour && body.five_hour.utilization != null) {
      windows.push({ label: "5h session", used_percent: body.five_hour.utilization, resets_at: body.five_hour.resets_at });
    }
    if (body.seven_day && body.seven_day.utilization != null) {
      windows.push({ label: "7d weekly", used_percent: body.seven_day.utilization, resets_at: body.seven_day.resets_at });
    }
    if (body.seven_day_opus && body.seven_day_opus.utilization != null) {
      windows.push({ label: "7d Opus", used_percent: body.seven_day_opus.utilization, resets_at: body.seven_day_opus.resets_at });
    }
    if (body.seven_day_sonnet && body.seven_day_sonnet.utilization != null) {
      windows.push({ label: "7d Sonnet", used_percent: body.seven_day_sonnet.utilization, resets_at: body.seven_day_sonnet.resets_at });
    }
    let extra_usage = null;
    if (body.extra_usage?.is_enabled || body.spend?.enabled) {
      const currency = body.extra_usage?.currency ?? body.spend?.used?.currency ?? "USD";
      const decimals = body.extra_usage?.decimal_places ?? 2;
      const usedMinor = body.spend?.used?.amount_minor ?? body.extra_usage?.used_credits ?? 0;
      const limitMinor = body.spend?.limit?.amount_minor ?? body.extra_usage?.monthly_limit ?? 0;
      const usedPct = body.extra_usage?.utilization ?? body.spend?.percent ?? 0;
      extra_usage = {
        used: money(usedMinor, currency, decimals),
        limit: money(limitMinor, currency, decimals),
        balance_left: money(Math.max(0, limitMinor - usedMinor), currency, decimals),
        used_percent: usedPct
      };
    }
    const credits = await creditsPromise;
    readAt.claude = clock();
    report.claude = {
      account,
      plan: s.plan ?? "pro",
      windows,
      extra_usage,
      limit_resets: claudeLimitResets(body, now),
      ...credits ? { credits: credits.credits, credits_read_at: credits.read_at } : {}
    };
  })().catch(() => {});
  const codexPromise = (async () => {
    if (!plan.codex)
      return;
    attemptedAt.codex = now;
    const codexSignIns = await codexSignInsFn().catch(() => []);
    const s = codexSignIns[0];
    if (!s)
      return;
    if (!force && isTokenExpired(s.expiresAt, now))
      return;
    const headers = {
      authorization: `Bearer ${s.token}`,
      accept: "application/json",
      ...s.chatgptAccount ? { "chatgpt-account-id": s.chatgptAccount } : {}
    };
    const [usageRes, creditsRes] = await Promise.all([
      fetchFn("https://chatgpt.com/backend-api/wham/usage", {
        headers,
        signal: AbortSignal.timeout(3500)
      }),
      fetchFn("https://chatgpt.com/backend-api/wham/rate-limit-reset-credits", {
        headers,
        signal: AbortSignal.timeout(3500)
      }).catch(() => null)
    ]);
    if (!usageRes.ok)
      return;
    const body = await usageRes.json();
    const creditsBody = creditsRes && creditsRes.ok ? await creditsRes.json() : null;
    const rate = body.rate_limit ?? {};
    const windows = [];
    if (rate.primary_window && rate.primary_window.used_percent != null) {
      const resetIso = rate.primary_window.reset_at ? new Date(rate.primary_window.reset_at * 1000).toISOString() : null;
      windows.push({ label: "5h session", used_percent: rate.primary_window.used_percent, resets_at: resetIso });
    }
    if (rate.secondary_window && rate.secondary_window.used_percent != null) {
      const resetIso = rate.secondary_window.reset_at ? new Date(rate.secondary_window.reset_at * 1000).toISOString() : null;
      windows.push({ label: "Weekly", used_percent: rate.secondary_window.used_percent, resets_at: resetIso });
    }
    const availableResets = body.rate_limit_reset_credits?.available_count ?? 0;
    const rawCredits = Array.isArray(creditsBody?.credits) ? creditsBody.credits : [];
    const items = rawCredits.filter((c) => c.status === "available").map((c) => ({
      id: c.id,
      title: c.title ?? "Rate limit reset",
      status: c.status,
      granted_at: c.granted_at,
      expires_at: c.expires_at,
      description: c.description
    })).sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
    readAt.codex = clock();
    report.codex = {
      account: s.account?.label ?? body.email ?? "default",
      plan: s.plan ?? body.plan_type ?? "plus",
      windows,
      resets: {
        available: availableResets,
        items
      }
    };
  })().catch(() => {});
  const agyPromise = (async () => {
    if (!plan.antigravity)
      return;
    attemptedAt.antigravity = now;
    let agyData = null;
    let agyReadAt = clock();
    const agyCacheFile = join4(cacheDir, "herdr-agy-usage.json");
    try {
      let agyPath = agyCacheFile;
      if (!options.cacheDir && !existsSync3(agyPath) && existsSync3("/tmp/herdr-agy-usage.json")) {
        agyPath = "/tmp/herdr-agy-usage.json";
      }
      if (existsSync3(agyPath)) {
        const stat = await Bun.file(agyPath).stat();
        if (clock() - stat.mtimeMs < 120000) {
          agyData = JSON.parse(await Bun.file(agyPath).text());
          agyReadAt = stat.mtimeMs;
        }
      }
    } catch {}
    const agySignIns = await agySignInsFn().catch(() => []);
    const s = agySignIns[0];
    const account = s?.account?.label ?? "default";
    if (!agyData) {
      const agyBin = resolveBinaryFn("agy");
      if (agyBin) {
        try {
          const child = Bun.spawn([agyBin, "-p", "/usage", "--output-format", "json"], {
            stdout: "pipe",
            stderr: "ignore"
          });
          const timer = setTimeout(() => {
            try {
              child.kill();
            } catch {}
          }, 4500);
          const text = await new Response(child.stdout).text();
          clearTimeout(timer);
          if (await child.exited === 0 && text) {
            const parsed = JSON.parse(text);
            if (parsed.command?.data?.groups) {
              agyData = parsed.command.data;
              try {
                mkdirSync2(cacheDir, { recursive: true });
                writeFileSync2(agyCacheFile, JSON.stringify(agyData));
              } catch {}
            }
          }
        } catch {}
      }
    }
    if (agyData?.groups) {
      const groups = agyData.groups.map((g) => {
        const models = g.description?.startsWith("Models within this group:") ? g.description.replace(/^Models within this group:\s*/i, "") : undefined;
        const buckets = (g.buckets ?? []).map((b) => {
          const remFraction = b.remaining_fraction ?? b.remainingFraction ?? 0;
          return {
            label: b.name ?? (b.window === "5h" ? "5h limit" : b.window === "weekly" ? "Weekly limit" : "Limit"),
            remaining_percent: Math.round(remFraction * 100),
            resets_at: agyReset(b.reset_time ?? b.resetTime),
            description: b.description
          };
        });
        return {
          name: g.name,
          models,
          buckets
        };
      });
      readAt.antigravity = agyReadAt;
      report.antigravity = {
        account,
        groups
      };
      return;
    }
    if (!s || !force && isTokenExpired(s.expiresAt, now))
      return;
    const headers = {
      authorization: `Bearer ${s.token}`,
      accept: "application/json",
      "content-type": "application/json",
      "user-agent": "antigravity"
    };
    let res = await fetchFn("https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(3000)
    }).catch(() => null);
    if (!res || !res.ok) {
      res = await fetchFn("https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary", {
        method: "POST",
        headers,
        body: "{}",
        signal: AbortSignal.timeout(3000)
      }).catch(() => null);
    }
    if (!res || !res.ok)
      return;
    const body = await res.json();
    const rawGroups = body.groups ?? body.response?.groups;
    const groupsRaw = Array.isArray(rawGroups) ? rawGroups : [];
    const groups = groupsRaw.map((g) => ({
      name: g.displayName ?? g.name ?? "Model group",
      models: g.description?.replace(/^Models within this group:\s*/i, "") ?? "",
      buckets: (g.buckets ?? []).map((b) => {
        const bucketId = String(b.bucketId ?? "");
        const is5h = b.window === "5h" || bucketId.endsWith("-5h");
        const isWeekly = b.window === "weekly" || bucketId.endsWith("-weekly");
        return {
          label: is5h ? "5h limit" : isWeekly ? "Weekly limit" : b.displayName ?? b.name ?? "Limit",
          remaining_percent: Math.round((b.remainingFraction ?? 0) * 100),
          resets_at: agyReset(b.resetTime)
        };
      })
    }));
    if (groups.length > 0) {
      readAt.antigravity = clock();
      report.antigravity = {
        account,
        groups
      };
    }
  })().catch(() => {});
  const othersPromise = (async () => {
    if (!plan.others)
      return;
    attemptedAt.others = now;
    const others = await otherProvidersFn();
    report.others = others;
    const fetchNow = clock();
    for (const p of others)
      readAt[p.id] = fetchNow;
  })().catch(() => {});
  await Promise.allSettled([claudePromise, codexPromise, agyPromise, othersPromise]);
  try {
    const mergeNow = clock();
    const [diskAny, diskComplete] = await Promise.all([
      getCachedReport(24 * 3600000, { allowPartial: true, now: mergeNow, cacheDir }),
      getCachedReport(24 * 3600000, { now: mergeNow, cacheDir })
    ]);
    const sources = [diskAny, diskComplete, prevAny, prevComplete].filter((s) => Boolean(s));
    const newestSourceFor = (id) => {
      let best = null;
      let bestTime = -1;
      for (const src of sources) {
        if (!src[id])
          continue;
        const t = src.read_at?.[id] ?? 0;
        if (!best || t > bestTime) {
          best = src;
          bestTime = t;
        }
      }
      return best;
    };
    const mergePrimary = (id) => {
      const from = newestSourceFor(id);
      if (!from?.[id])
        return;
      const fromTime = from.read_at?.[id] ?? 0;
      const curTime = readAt[id] ?? 0;
      if (!report[id] || fromTime > curTime) {
        report[id] = from[id];
        if (fromTime > 0)
          readAt[id] = fromTime;
      }
    };
    mergePrimary("claude");
    if (report.claude) {
      let bestCredits = report.claude.credits;
      let bestCreditsAt = report.claude.credits_read_at ?? -1;
      for (const src of sources) {
        const c = src.claude;
        if (!c || c.account !== report.claude.account || c.credits === undefined)
          continue;
        const at = c.credits_read_at ?? 0;
        if (bestCredits === undefined || at > bestCreditsAt) {
          bestCredits = c.credits;
          bestCreditsAt = at;
        }
      }
      if (bestCredits !== undefined) {
        report.claude.credits = bestCredits;
        if (bestCreditsAt >= 0)
          report.claude.credits_read_at = bestCreditsAt;
      }
    }
    mergePrimary("codex");
    mergePrimary("antigravity");
    const otherKey = (p) => `${p.id}\x00${p.account}`;
    const othersReadTime = (src) => src.others.reduce((max, p) => Math.max(max, src.read_at?.[p.id] ?? 0), 0);
    let newestOthers = null;
    let newestOthersTime = -1;
    for (const src of sources) {
      if (!src.others?.length)
        continue;
      const t = othersReadTime(src);
      if (!newestOthers || t > newestOthersTime) {
        newestOthers = src;
        newestOthersTime = t;
      }
    }
    if (report.others.length === 0) {
      if (newestOthers) {
        report.others = newestOthers.others;
        for (const p of newestOthers.others) {
          const t = newestOthers.read_at?.[p.id];
          if (t)
            readAt[p.id] = t;
        }
      }
    } else if (newestOthers) {
      const curOtherReadAt = { ...readAt };
      const byKey = new Map;
      for (const p of report.others)
        byKey.set(otherKey(p), p);
      for (const p of newestOthers.others) {
        const key = otherKey(p);
        const fromTime = newestOthers.read_at?.[p.id] ?? 0;
        const curTime = curOtherReadAt[p.id] ?? 0;
        if (byKey.has(key) && fromTime > curTime) {
          byKey.set(key, p);
          if (fromTime > 0)
            readAt[p.id] = fromTime;
        }
      }
      report.others = [...byKey.values()];
    }
    for (const src of sources) {
      for (const [id, t] of Object.entries(src.attempted_at ?? {})) {
        if (typeof t === "number" && Number.isFinite(t) && t > (attemptedAt[id] ?? 0)) {
          attemptedAt[id] = t;
        }
      }
    }
    const codexWithItems = sources.find((src) => src.codex?.account === report.codex?.account && src.codex.resets.items.length > 0);
    if (report.codex && report.codex.resets.available > 0 && report.codex.resets.items.length === 0 && codexWithItems?.codex) {
      report.codex.resets.items = codexWithItems.codex.resets.items.filter((item) => {
        const exp = Date.parse(item.expires_at);
        return !Number.isFinite(exp) || exp > mergeNow;
      }).slice(0, report.codex.resets.available);
    }
    for (const src of sources) {
      if (src.timestamp > report.timestamp)
        report.timestamp = src.timestamp;
    }
  } catch {}
  report.read_at = readAt;
  report.attempted_at = attemptedAt;
  const ttls = { ...plan.ttls };
  for (const p of report.others)
    ttls[p.id] = plan.ttls.others;
  report.ttl = ttls;
  saveCachedReport(report, cacheDir);
  return report;
}

// src/history/prices.ts
var day = 86400000;
var catalog = "https://models.dev/api.json";
var emptyCost = () => ({ usd: 0, missing: 0, estimated: 0 });
function addCost(total, part) {
  total.usd += part.usd;
  total.missing += part.missing;
  total.estimated += part.estimated;
}
function savePrices(db, data, at) {
  const latest = db.query("SELECT * FROM api_prices WHERE route = ? AND model = ? ORDER BY effective_at DESC LIMIT 1");
  const insert = db.query("INSERT INTO api_prices VALUES (?, ?, ?, ?, ?, ?, ?)");
  let valid = 0;
  for (const [route, provider] of Object.entries(data)) {
    for (const [model, entry] of Object.entries(provider?.models ?? {})) {
      const rate = entry?.cost;
      if (!rate)
        continue;
      const { input, output, cache_read = input, cache_write = input } = rate;
      if (![input, output, cache_read, cache_write].every((n) => Number.isFinite(n) && n >= 0))
        continue;
      valid++;
      const old = latest.get(route, model);
      if (old && old.input === input && old.output === output && old.cache_read === cache_read && old.cache_write === cache_write)
        continue;
      insert.run(route, model, at, input, output, cache_read, cache_write);
    }
  }
  if (!valid)
    throw new Error("No usable API prices");
}
async function refreshPrices(file = historyFile()) {
  const db = openHistoryDatabase(file);
  try {
    const now = Date.now();
    const claim = db.run(`INSERT INTO price_check VALUES (1, ?)
      ON CONFLICT(id) DO UPDATE SET checked_at = excluded.checked_at WHERE checked_at <= ?`, [now, now - day]);
    if (!claim.changes)
      return;
    try {
      const response = await fetch(catalog, { signal: AbortSignal.timeout(5000) });
      if (!response.ok)
        throw new Error(`Price catalog returned HTTP ${response.status}`);
      const data = await response.json();
      db.transaction(() => savePrices(db, data, Date.now())).immediate();
    } catch (error) {
      db.run("UPDATE price_check SET checked_at = ? WHERE checked_at = ?", [now - day + 3600000, now]);
      throw error;
    }
  } finally {
    db.close();
  }
}
function priceLookup(db) {
  const prices = new Map;
  if (db.query("SELECT 1 FROM sqlite_schema WHERE name = 'api_prices'").get()) {
    for (const price of db.query("SELECT * FROM api_prices ORDER BY effective_at DESC").all()) {
      const key = price.route + "/" + price.model;
      const history = prices.get(key) ?? [];
      history.push(price);
      prices.set(key, history);
    }
  }
  return (row, input, output, read, write) => {
    if (!(input + output + read + write))
      return emptyCost();
    const route = row.model_provider ?? (row.provider === "pi" ? row.model.split("/")[0] : null) ?? { codex: "openai", claude: "anthropic", antigravity: "google" }[row.provider];
    const key = row.model.startsWith(route + "/") ? row.model : route + "/" + row.model;
    if (key.startsWith("openrouter/") && key.endsWith(":free"))
      return emptyCost();
    const history = prices.get(key);
    if (!history)
      return { usd: 0, missing: 1, estimated: 0 };
    const rate = history.find((p) => p.effective_at <= row.observed_at) ?? history[history.length - 1];
    return {
      usd: (input * rate.input + output * rate.output + read * rate.cache_read + write * rate.cache_write) / 1e6,
      missing: 0,
      estimated: Number(rate.effective_at > row.observed_at)
    };
  };
}

// src/history/historical.ts
import { existsSync as existsSync4 } from "fs";
var MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December"
];
var WEEKDAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
var PROVIDER_NAMES = {
  claude: "Claude Code",
  codex: "Codex",
  antigravity: "Antigravity",
  opencode: "OpenCode",
  pi: "Pi"
};
var TOP_SERIES_LIMIT = 7;
var LEADERBOARD_LIMIT = 10;
var FACET_MODEL_LIMIT = 250;
var round1 = (value) => Math.round(value * 10) / 10;
function providerDisplay(id) {
  return PROVIDER_NAMES[id] ?? id;
}
function cleanFilter(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed || trimmed.toLowerCase() === "all" || trimmed === "*")
    return "all";
  return trimmed;
}
function parseHorizon(value) {
  const v = String(value ?? "").toLowerCase();
  return v === "d" || v === "w" || v === "m" || v === "y" ? v : "m";
}
function formatHourShort(hour) {
  if (hour === 0)
    return "12a";
  if (hour < 12)
    return `${hour}a`;
  if (hour === 12)
    return "12p";
  return `${hour - 12}p`;
}
function formatHourClock(hour) {
  const h = (hour % 24 + 24) % 24;
  return `${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`;
}
function formatShortDate(date, includeYear = false) {
  const base = `${MONTHS_SHORT[date.getMonth()]} ${date.getDate()}`;
  return includeYear ? `${base}, ${date.getFullYear()}` : base;
}
function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}
function buildHorizonWindow(horizon, offset, now) {
  const safeOffset = Number.isFinite(offset) ? Math.min(0, Math.trunc(offset)) : 0;
  const current = new Date(now);
  const curY = current.getFullYear();
  const curM = current.getMonth();
  const curD = current.getDate();
  if (horizon === "d") {
    const target = new Date(curY, curM, curD + safeOffset, 0, 0, 0, 0);
    const tY = target.getFullYear();
    const tM = target.getMonth();
    const tD = target.getDate();
    const startMs = target.getTime();
    const endMs = new Date(tY, tM, tD + 1, 0, 0, 0, 0).getTime();
    const prevStart = new Date(tY, tM, tD - 1, 0, 0, 0, 0);
    const prevStartMs = prevStart.getTime();
    const prevEndMs = safeOffset === 0 ? Math.min(startMs, prevStartMs + Math.max(0, now - startMs)) : startMs;
    const dateTag = formatShortDate(target, tY !== curY);
    const label = safeOffset === 0 ? `Today \xB7 ${dateTag}` : safeOffset === -1 ? `Yesterday \xB7 ${dateTag}` : `${WEEKDAYS_SHORT[target.getDay()]}, ${formatShortDate(target, true)}`;
    const buckets = [];
    for (let h = 0;h < 24; h += 1) {
      const bStart = new Date(tY, tM, tD, h, 0, 0, 0).getTime();
      const bEnd = h === 23 ? endMs : new Date(tY, tM, tD, h + 1, 0, 0, 0).getTime();
      buckets.push({
        startMs: bStart,
        endMs: bEnd,
        label: `${dateTag} \xB7 ${formatHourClock(h)}\u2013${formatHourClock(h + 1)}`,
        axisLabel: h % 4 === 0 ? formatHourShort(h) : ""
      });
    }
    return { startMs, endMs, prevStartMs, prevEndMs, label, unitSummary: "24 hours", buckets };
  }
  if (horizon === "w") {
    const dow = (current.getDay() + 6) % 7;
    const monday = new Date(curY, curM, curD - dow + safeOffset * 7, 0, 0, 0, 0);
    const mY = monday.getFullYear();
    const mM = monday.getMonth();
    const mD = monday.getDate();
    const startMs = monday.getTime();
    const endMs = new Date(mY, mM, mD + 7, 0, 0, 0, 0).getTime();
    const sunday = new Date(mY, mM, mD + 6, 0, 0, 0, 0);
    const prevStartMs = new Date(mY, mM, mD - 7, 0, 0, 0, 0).getTime();
    const prevEndMs = safeOffset === 0 ? Math.min(startMs, prevStartMs + Math.max(0, now - startMs)) : startMs;
    const crossYear = monday.getFullYear() !== sunday.getFullYear();
    const showYear = monday.getFullYear() !== curY || crossYear;
    const span = `${formatShortDate(monday, crossYear)} \u2013 ${formatShortDate(sunday, showYear)}`;
    const label = safeOffset === 0 ? `This week \xB7 ${span}` : span;
    const buckets = [];
    for (let i = 0;i < 7; i += 1) {
      const day = new Date(mY, mM, mD + i, 0, 0, 0, 0);
      const bStart = day.getTime();
      const bEnd = new Date(mY, mM, mD + i + 1, 0, 0, 0, 0).getTime();
      buckets.push({
        startMs: bStart,
        endMs: bEnd,
        label: `${WEEKDAYS_SHORT[day.getDay()]}, ${formatShortDate(day, day.getFullYear() !== curY)}`,
        axisLabel: `${WEEKDAYS_SHORT[day.getDay()]} ${day.getDate()}`
      });
    }
    return { startMs, endMs, prevStartMs, prevEndMs, label, unitSummary: "7 days", buckets };
  }
  if (horizon === "m") {
    const first = new Date(curY, curM + safeOffset, 1, 0, 0, 0, 0);
    const fY = first.getFullYear();
    const fM = first.getMonth();
    const count = daysInMonth(fY, fM);
    const startMs = first.getTime();
    const endMs = new Date(fY, fM + 1, 1, 0, 0, 0, 0).getTime();
    const prevFirst = new Date(fY, fM - 1, 1, 0, 0, 0, 0);
    const prevStartMs = prevFirst.getTime();
    let prevEndMs = startMs;
    if (safeOffset === 0) {
      const prevDays = daysInMonth(prevFirst.getFullYear(), prevFirst.getMonth());
      const clampedDay = Math.min(curD, prevDays);
      const prevSameMoment = new Date(prevFirst.getFullYear(), prevFirst.getMonth(), clampedDay, current.getHours(), current.getMinutes(), current.getSeconds(), current.getMilliseconds()).getTime();
      prevEndMs = Math.min(startMs, prevSameMoment);
    }
    const label = `${MONTHS_LONG[fM]} ${fY}`;
    const buckets = [];
    for (let d = 1;d <= count; d += 1) {
      const day = new Date(fY, fM, d, 0, 0, 0, 0);
      const bStart = day.getTime();
      const bEnd = new Date(fY, fM, d + 1, 0, 0, 0, 0).getTime();
      const showTick = d === 1 || d % 5 === 1 && count - d >= 2;
      buckets.push({
        startMs: bStart,
        endMs: bEnd,
        label: `${WEEKDAYS_SHORT[day.getDay()]}, ${formatShortDate(day, fY !== curY)}`,
        axisLabel: showTick ? `${MONTHS_SHORT[fM]} ${d}` : ""
      });
    }
    return { startMs, endMs, prevStartMs, prevEndMs, label, unitSummary: `${count} days`, buckets };
  }
  const targetYear = curY + safeOffset;
  const startMs = new Date(targetYear, 0, 1, 0, 0, 0, 0).getTime();
  const endMs = new Date(targetYear + 1, 0, 1, 0, 0, 0, 0).getTime();
  const prevStartMs = new Date(targetYear - 1, 0, 1, 0, 0, 0, 0).getTime();
  let prevEndMs = startMs;
  if (safeOffset === 0) {
    const clampedDay = Math.min(curD, daysInMonth(targetYear - 1, curM));
    const prevSameMoment = new Date(targetYear - 1, curM, clampedDay, current.getHours(), current.getMinutes(), current.getSeconds(), current.getMilliseconds()).getTime();
    prevEndMs = Math.min(startMs, prevSameMoment);
  }
  const buckets = [];
  let lastLabeledMonth = -1;
  for (let w = 0;w < 52; w += 1) {
    const bStartDate = new Date(targetYear, 0, 1 + w * 7, 0, 0, 0, 0);
    const bEndDate = w === 51 ? new Date(targetYear + 1, 0, 1, 0, 0, 0, 0) : new Date(targetYear, 0, 1 + (w + 1) * 7, 0, 0, 0, 0);
    const lastDay = new Date(bEndDate.getTime() - 1);
    const month = bStartDate.getMonth();
    const axisLabel = month !== lastLabeledMonth ? MONTHS_SHORT[month] : "";
    lastLabeledMonth = month;
    buckets.push({
      startMs: bStartDate.getTime(),
      endMs: bEndDate.getTime(),
      label: `${formatShortDate(bStartDate)} \u2013 ${formatShortDate(lastDay, true)}`,
      axisLabel
    });
  }
  return {
    startMs,
    endMs,
    prevStartMs,
    prevEndMs,
    label: String(targetYear),
    unitSummary: "52 weeks",
    buckets
  };
}
function compareChange(current, previous) {
  if (previous === null)
    return { deltaPct: null, deltaKind: "none" };
  if (previous === 0) {
    if (current === 0)
      return { deltaPct: 0, deltaKind: "flat" };
    return { deltaPct: null, deltaKind: "new" };
  }
  const pct = round1((current - previous) / previous * 100);
  if (pct === 0)
    return { deltaPct: 0, deltaKind: "flat" };
  return { deltaPct: pct, deltaKind: pct > 0 ? "up" : "down" };
}
function tokenSum(row, includeCache) {
  return row.input_tokens + row.output_tokens + (includeCache ? row.cache_read_tokens + row.cache_write_tokens : 0);
}
function bucketIndexFor(buckets, timestamp) {
  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = lo + hi >> 1;
    const b = buckets[mid];
    if (timestamp < b.startMs)
      hi = mid - 1;
    else if (timestamp >= b.endMs)
      lo = mid + 1;
    else
      return mid;
  }
  return -1;
}
function emptyPayload(horizon, offset, includeCache, filters, win, now, backfill = { pendingFiles: 0, totalFiles: 0 }) {
  return {
    version: 1,
    horizon,
    offset,
    includeCache,
    filters,
    latestActivityMs: null,
    range: {
      startMs: win.startMs,
      endMs: win.endMs,
      elapsedEndMs: Math.min(now, win.endMs),
      label: win.label,
      subtitle: `${win.unitSummary} \xB7 ${includeCache ? "cache included" : "cache excluded"}`,
      hasNext: offset < 0
    },
    summary: {
      totalTokens: 0,
      prevTotalTokens: null,
      deltaPct: null,
      deltaKind: "none",
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      cacheHitRate: null,
      sessions: 0,
      events: 0,
      unmeasuredEvents: 0,
      topModel: null,
      peakBucket: null
    },
    series: {
      models: [],
      maxBucketTotal: 0,
      maxModelBucket: 0,
      maxCumulativeTotal: 0,
      maxModelCumulative: 0,
      buckets: win.buckets.map((spec) => ({
        startMs: spec.startMs,
        endMs: spec.endMs,
        label: spec.label,
        axisLabel: spec.axisLabel,
        future: spec.startMs > now,
        total: 0,
        cumulativeTotal: 0,
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        events: 0,
        byModel: {},
        cumulativeByModel: {}
      }))
    },
    leaderboard: { totalModels: 0, entries: [] },
    facets: { providers: [], models: [] },
    backfill
  };
}
function readHistorical(options = {}, file = historyFile(), backfill = { pendingFiles: 0, totalFiles: 0 }) {
  const now = options.now ?? Date.now();
  const horizon = parseHorizon(options.horizon);
  const offset = Number.isFinite(options.offset) ? Math.min(0, Math.trunc(options.offset)) : 0;
  const includeCache = options.includeCache !== false;
  const providerFilter = cleanFilter(options.provider);
  const modelFilter = cleanFilter(options.model);
  const filters = { provider: providerFilter, model: modelFilter };
  const win = buildHorizonWindow(horizon, offset, now);
  if (!existsSync4(file)) {
    return emptyPayload(horizon, offset, includeCache, filters, win, now, backfill);
  }
  const db = openHistoryDatabase(file, true);
  try {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'model_usage'").get()) {
      return emptyPayload(horizon, offset, includeCache, filters, win, now, backfill);
    }
    const cols = new Set(db.query("PRAGMA table_info(model_usage)").all().map((c) => c.name));
    if (!cols.has("input_tokens")) {
      const legacyCount = db.query("SELECT COUNT(*) AS c FROM model_usage WHERE observed_at >= ? AND observed_at < ?").get(win.startMs, win.endMs)?.c ?? 0;
      const result = emptyPayload(horizon, offset, includeCache, filters, win, now, backfill);
      result.summary.unmeasuredEvents = legacyCount;
      return result;
    }
    const whereParts = ["observed_at >= ?", "observed_at < ?"];
    const params = [win.startMs, win.endMs];
    if (providerFilter !== "all") {
      whereParts.push("provider = ?");
      params.push(providerFilter);
    }
    if (modelFilter !== "all") {
      whereParts.push("model = ?");
      params.push(modelFilter);
    }
    const rows = db.query(`
      SELECT provider, observed_at, model, ${cols.has("model_provider") ? "model_provider" : "NULL AS model_provider"}, effort, session_id, source_kind,
             input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, reasoning_tokens
      FROM model_usage
      WHERE ${whereParts.join(" AND ")}
      ORDER BY observed_at
    `).all(...params);
    const prevWhereParts = ["observed_at >= ?", "observed_at < ?", "input_tokens IS NOT NULL"];
    const prevParams = [win.prevStartMs, win.prevEndMs];
    if (providerFilter !== "all") {
      prevWhereParts.push("provider = ?");
      prevParams.push(providerFilter);
    }
    if (modelFilter !== "all") {
      prevWhereParts.push("model = ?");
      prevParams.push(modelFilter);
    }
    const prevRows = db.query(`
      SELECT model,
             SUM(COALESCE(input_tokens, 0)) AS input_tokens,
             SUM(COALESCE(output_tokens, 0)) AS output_tokens,
             SUM(COALESCE(cache_read_tokens, 0)) AS cache_read_tokens,
             SUM(COALESCE(cache_write_tokens, 0)) AS cache_write_tokens
      FROM model_usage
      WHERE ${prevWhereParts.join(" AND ")}
      GROUP BY model
    `).all(...prevParams);
    const prevByModel = new Map;
    let prevTotalTokens = 0;
    for (const row of prevRows) {
      const sum = tokenSum(row, includeCache);
      prevByModel.set(row.model, sum);
      prevTotalTokens += sum;
    }
    const earliestMeasured = db.query("SELECT MIN(observed_at) AS earliest, MAX(observed_at) AS latest FROM model_usage WHERE input_tokens IS NOT NULL").get();
    const hasPrevHistory = earliestMeasured?.earliest != null && earliestMeasured.earliest < win.prevEndMs;
    const latestActivityMs = earliestMeasured?.latest ?? null;
    const allKnownProviders = db.query("SELECT DISTINCT provider FROM model_usage WHERE input_tokens IS NOT NULL ORDER BY provider").all().map((r) => r.provider);
    const windowFacetRows = db.query(`
      SELECT provider, model,
             SUM(COALESCE(input_tokens, 0)) AS input_tokens,
             SUM(COALESCE(output_tokens, 0)) AS output_tokens,
             SUM(COALESCE(cache_read_tokens, 0)) AS cache_read_tokens,
             SUM(COALESCE(cache_write_tokens, 0)) AS cache_write_tokens,
             COUNT(DISTINCT session_id) AS sessions
      FROM model_usage
      WHERE observed_at >= ? AND observed_at < ? AND input_tokens IS NOT NULL
      GROUP BY provider, model
    `).all(win.startMs, win.endMs);
    const providerFacetMap = new Map;
    for (const p of allKnownProviders)
      providerFacetMap.set(p, { tokens: 0, sessions: 0 });
    const modelFacetMap = new Map;
    for (const r of windowFacetRows) {
      const tokens = tokenSum(r, includeCache);
      if (modelFilter === "all" || r.model === modelFilter) {
        const entry = providerFacetMap.get(r.provider) ?? { tokens: 0, sessions: 0 };
        entry.tokens += tokens;
        entry.sessions += r.sessions;
        providerFacetMap.set(r.provider, entry);
      }
      if (providerFilter === "all" || r.provider === providerFilter) {
        const entry = modelFacetMap.get(r.model) ?? { tokens: 0, sessions: 0 };
        entry.tokens += tokens;
        entry.sessions += r.sessions;
        modelFacetMap.set(r.model, entry);
      }
    }
    if (providerFilter !== "all" && !providerFacetMap.has(providerFilter)) {
      providerFacetMap.set(providerFilter, { tokens: 0, sessions: 0 });
    }
    if (modelFilter !== "all" && !modelFacetMap.has(modelFilter)) {
      modelFacetMap.set(modelFilter, { tokens: 0, sessions: 0 });
    }
    const providerFacets = [...providerFacetMap.entries()].map(([value, stat]) => ({ value, label: providerDisplay(value), tokens: stat.tokens, sessions: stat.sessions })).sort((a, b) => b.tokens - a.tokens || a.label.localeCompare(b.label));
    const allModelFacets = [...modelFacetMap.entries()].map(([value, stat]) => ({ value, tokens: stat.tokens, sessions: stat.sessions })).sort((a, b) => b.tokens - a.tokens || a.value.localeCompare(b.value));
    const modelFacets = allModelFacets.slice(0, FACET_MODEL_LIMIT);
    if (modelFilter !== "all" && !modelFacets.some((m) => m.value === modelFilter)) {
      const selected = allModelFacets.find((m) => m.value === modelFilter);
      if (selected) {
        if (modelFacets.length >= FACET_MODEL_LIMIT)
          modelFacets.pop();
        modelFacets.push(selected);
      }
    }
    const bucketAccum = win.buckets.map((spec) => ({
      spec,
      cost: emptyCost(),
      total: 0,
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      events: 0,
      byModel: new Map
    }));
    const modelGroups = new Map;
    const allSessions = new Set;
    const estimate = priceLookup(db);
    const cost = emptyCost();
    let totalTokens = 0;
    let inputTokens = 0;
    let outputTokens = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let reasoningTokens = 0;
    let events = 0;
    let unmeasuredEvents = 0;
    for (const row of rows) {
      if (row.input_tokens === null) {
        if (row.source_kind === null)
          unmeasuredEvents += 1;
        continue;
      }
      const input = row.input_tokens ?? 0;
      const output = row.output_tokens ?? 0;
      const cacheRead = row.cache_read_tokens ?? 0;
      const cacheWrite = row.cache_write_tokens ?? 0;
      const reasoning = row.reasoning_tokens ?? 0;
      const tokens = input + output + (includeCache ? cacheRead + cacheWrite : 0);
      const eventCost = estimate(row, input, output, cacheRead, cacheWrite);
      addCost(cost, eventCost);
      totalTokens += tokens;
      inputTokens += input;
      outputTokens += output;
      cacheReadTokens += cacheRead;
      cacheWriteTokens += cacheWrite;
      reasoningTokens += reasoning;
      events += 1;
      if (row.session_id)
        allSessions.add(row.session_id);
      let group = modelGroups.get(row.model);
      if (!group) {
        group = {
          cost: emptyCost(),
          model: row.model,
          tokens: 0,
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          reasoning: 0,
          events: 0,
          sessions: new Set,
          providers: new Map,
          efforts: new Map
        };
        modelGroups.set(row.model, group);
      }
      addCost(group.cost, eventCost);
      group.tokens += tokens;
      group.input += input;
      group.output += output;
      group.cacheRead += cacheRead;
      group.cacheWrite += cacheWrite;
      group.reasoning += reasoning;
      group.events += 1;
      if (row.session_id)
        group.sessions.add(row.session_id);
      group.providers.set(row.provider, (group.providers.get(row.provider) ?? 0) + Math.max(tokens, 1));
      if (row.effort) {
        group.efforts.set(row.effort, (group.efforts.get(row.effort) ?? 0) + Math.max(tokens, 1));
      }
      const idx = bucketIndexFor(win.buckets, row.observed_at);
      if (idx >= 0) {
        const b = bucketAccum[idx];
        addCost(b.cost, eventCost);
        b.total += tokens;
        b.input += input;
        b.output += output;
        b.cacheRead += cacheRead;
        b.cacheWrite += cacheWrite;
        b.events += 1;
        if (tokens > 0) {
          b.byModel.set(row.model, (b.byModel.get(row.model) ?? 0) + tokens);
        }
      }
    }
    const sortedGroups = [...modelGroups.values()].sort((a, b) => b.tokens - a.tokens || b.events - a.events || a.model.localeCompare(b.model));
    const topModels = sortedGroups.filter((g) => g.tokens > 0).slice(0, TOP_SERIES_LIMIT).map((g) => g.model);
    const keepSet = new Set(topModels);
    let hasOther = false;
    for (const b of bucketAccum) {
      for (const [m, t] of b.byModel) {
        if (t > 0 && !keepSet.has(m)) {
          hasOther = true;
          break;
        }
      }
      if (hasOther)
        break;
    }
    const seriesModels = hasOther ? [...topModels, "Other"] : topModels;
    let runningTotal = 0;
    const runningByModel = new Map;
    let maxBucketTotal = 0;
    let maxModelBucket = 0;
    let maxCumulativeTotal = 0;
    let maxModelCumulative = 0;
    let peakBucket = null;
    const cumulativeCost = emptyCost();
    const buckets = bucketAccum.map((b) => {
      const future = b.spec.startMs > now;
      const byModel = {};
      let other = 0;
      for (const name of topModels) {
        const val = b.byModel.get(name) ?? 0;
        if (val > 0) {
          byModel[name] = val;
          if (val > maxModelBucket)
            maxModelBucket = val;
        }
      }
      for (const [name, val] of b.byModel) {
        if (!keepSet.has(name))
          other += val;
      }
      if (other > 0) {
        byModel.Other = other;
        if (other > maxModelBucket)
          maxModelBucket = other;
      }
      if (!future) {
        addCost(cumulativeCost, b.cost);
        runningTotal += b.total;
        if (runningTotal > maxCumulativeTotal)
          maxCumulativeTotal = runningTotal;
        for (const name of seriesModels) {
          const next = (runningByModel.get(name) ?? 0) + (byModel[name] ?? 0);
          runningByModel.set(name, next);
          if (next > maxModelCumulative)
            maxModelCumulative = next;
        }
      }
      const cumulativeByModel = {};
      if (!future) {
        for (const name of seriesModels) {
          const val = runningByModel.get(name) ?? 0;
          if (val > 0)
            cumulativeByModel[name] = val;
        }
      }
      if (b.total > maxBucketTotal)
        maxBucketTotal = b.total;
      if (b.total > 0 && (!peakBucket || b.total > peakBucket.tokens)) {
        peakBucket = { label: b.spec.label, tokens: b.total };
      }
      return {
        startMs: b.spec.startMs,
        endMs: b.spec.endMs,
        label: b.spec.label,
        axisLabel: b.spec.axisLabel,
        future,
        total: b.total,
        cost: b.cost,
        cumulativeCost: future ? emptyCost() : { ...cumulativeCost },
        cumulativeTotal: future ? 0 : runningTotal,
        input: b.input,
        output: b.output,
        cacheRead: b.cacheRead,
        cacheWrite: b.cacheWrite,
        events: b.events,
        byModel,
        cumulativeByModel
      };
    });
    const leaderboardEntries = sortedGroups.slice(0, LEADERBOARD_LIMIT).map((g, i) => {
      const providersSorted = [...g.providers.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const primaryProvider = providersSorted[0]?.[0] ?? "unknown";
      const prevTokens = hasPrevHistory ? prevByModel.get(g.model) ?? 0 : null;
      const change = compareChange(g.tokens, prevTokens);
      const effortSum = [...g.efforts.values()].reduce((acc, v) => acc + v, 0);
      const efforts = effortSum > 0 ? [...g.efforts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([effort, weight]) => ({ effort, sharePct: round1(weight / effortSum * 100) })) : [];
      return {
        rank: i + 1,
        cost: g.cost,
        model: g.model,
        provider: primaryProvider,
        providers: providersSorted.map(([p]) => p),
        tokens: g.tokens,
        input: g.input,
        output: g.output,
        cacheRead: g.cacheRead,
        cacheWrite: g.cacheWrite,
        reasoning: g.reasoning,
        sessions: g.sessions.size,
        events: g.events,
        sharePct: totalTokens > 0 ? round1(g.tokens / totalTokens * 100) : 0,
        prevTokens,
        deltaPct: change.deltaPct,
        deltaKind: change.deltaKind,
        efforts
      };
    });
    const summaryPrev = hasPrevHistory ? prevTotalTokens : null;
    const summaryChange = compareChange(totalTokens, summaryPrev);
    const inputSide = inputTokens + cacheReadTokens + cacheWriteTokens;
    const cacheHitRate = inputSide > 0 ? round1(cacheReadTokens / inputSide * 100) : null;
    const topEntry = leaderboardEntries[0] ?? null;
    return {
      version: 1,
      horizon,
      offset,
      includeCache,
      filters,
      latestActivityMs,
      range: {
        startMs: win.startMs,
        endMs: win.endMs,
        elapsedEndMs: Math.min(now, win.endMs),
        label: win.label,
        subtitle: `${win.unitSummary} \xB7 ${includeCache ? "cache included" : "cache excluded"}`,
        hasNext: offset < 0
      },
      summary: {
        cost,
        totalTokens,
        prevTotalTokens: summaryPrev,
        deltaPct: summaryChange.deltaPct,
        deltaKind: summaryChange.deltaKind,
        inputTokens,
        outputTokens,
        cacheReadTokens,
        cacheWriteTokens,
        reasoningTokens,
        cacheHitRate,
        sessions: allSessions.size,
        events,
        unmeasuredEvents,
        topModel: topEntry ? { model: topEntry.model, provider: topEntry.provider, tokens: topEntry.tokens, sharePct: topEntry.sharePct } : null,
        peakBucket
      },
      series: {
        models: seriesModels,
        maxBucketTotal,
        maxModelBucket,
        maxCumulativeTotal,
        maxModelCumulative,
        buckets
      },
      leaderboard: {
        totalModels: sortedGroups.length,
        entries: leaderboardEntries
      },
      facets: {
        providers: providerFacets,
        models: modelFacets
      },
      backfill
    };
  } finally {
    db.close();
  }
}

// src/history/burndown.ts
import { existsSync as existsSync5 } from "fs";
import { createHash as createHash3 } from "crypto";

// herdr-app/mods/usage-monitor/time.js
var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function allowanceSamples(report) {
  const ids = ["claude", "codex", "antigravity"].filter((id) => report?.[id]);
  for (const provider of report?.others ?? []) {
    if (!provider.problem)
      ids.push(provider.id);
  }
  return ids.map((id) => {
    const time = report.read_at?.[id];
    return { id, at: Number.isFinite(time) && time > 0 ? time : 0 };
  });
}
function sampleAge(at, now) {
  const minutes = Math.max(0, Math.floor((now - at) / 60000));
  if (!minutes)
    return "just now";
  if (minutes < 60)
    return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours >= 24)
    return `${Math.floor(hours / 24)}d${hours % 24 ? ` ${hours % 24}h` : ""} ago`;
  return `${hours}h${minutes % 60 ? ` ${minutes % 60}m` : ""} ago`;
}
var SAMPLE_NAMES = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
  grok: "Grok",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM"
};
var STALE_MS = 5 * 60000;
var STALE_GRACE_MS = 2 * 60000;
function staleThreshold(report, id) {
  const ttl = report?.ttl?.[id];
  return Number.isFinite(ttl) && ttl > 0 ? Math.max(STALE_MS, ttl + STALE_GRACE_MS) : STALE_MS;
}
function sampleStatus(report, now = Date.now()) {
  const samples = allowanceSamples(report);
  if (!samples.length)
    return { label: "No samples yet" };
  if (!report.read_at && Number.isFinite(report.timestamp) && report.timestamp > 0) {
    return {
      label: `Cached report ${sampleAge(report.timestamp, now)}`,
      detail: `Report saved ${localTime(report.timestamp, true)}. Individual sample times are unknown.`,
      stale: now - report.timestamp >= STALE_MS
    };
  }
  const times = samples.map((s) => s.at).filter(Boolean);
  const detail = samples.map(({ id, at }) => `${SAMPLE_NAMES[id] ?? id} \xB7 ${at ? `${sampleAge(at, now)} (${localTime(at, true)})` : "sample age unknown"}`).join(`
`);
  if (!times.length)
    return { label: "Sample age unknown", detail };
  const oldest = Math.min(...times);
  const age = sampleAge(oldest, now);
  const label = times.length < samples.length ? "Oldest known sample" : age !== sampleAge(Math.max(...times), now) ? "Oldest sample" : "Sampled";
  const stale = samples.some(({ id, at }) => at > 0 && now - at >= staleThreshold(report, id));
  return { label: `${label} ${age}`, detail, stale };
}
function localTime(value, seconds = false, now = new Date) {
  const date = new Date(value);
  const hours = date.getHours();
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const secondPart = seconds ? `:${String(date.getSeconds()).padStart(2, "0")}` : "";
  const clock = `${hours % 12 || 12}:${minutes}${secondPart} ${hours < 12 ? "AM" : "PM"}`;
  if (date.toDateString() === now.toDateString())
    return clock;
  const year = date.getFullYear() === now.getFullYear() ? "" : `, ${date.getFullYear()}`;
  return `${MONTHS[date.getMonth()]} ${date.getDate()}${year}, ${clock}`;
}
function duration(ms) {
  const minutes = Math.ceil(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return hours >= 48 ? `${Math.floor(hours / 24)}d ${hours % 24}h` : hours > 0 ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}

// herdr-app/mods/usage-monitor/pace.js
var HOUR = 3600000;
var DAY = 24 * HOUR;
var MARGIN = 20;
var WAIT_SOON = 2 * DAY;
var CREDIT_SOON = 3 * DAY;
function windowLength(text) {
  const s = String(text ?? "").toLowerCase();
  if (/\b5\s*h\b|five[\s-]hour/.test(s))
    return 5 * HOUR;
  if (/\b7\s*d\b|week/.test(s))
    return 7 * DAY;
  if (/\b24\s*h\b|\bday\b|daily/.test(s))
    return DAY;
  if (/month/.test(s))
    return 30 * DAY;
  return null;
}
function light({ remaining, resetsAt, length, now = Date.now() }) {
  if (!Number.isFinite(remaining))
    return { level: null };
  const reset = Date.parse(resetsAt ?? "");
  const msLeft = Number.isFinite(reset) ? reset - now : null;
  if (remaining <= 10)
    return { level: "tight", msLeft, ...forecast({ remaining, resetsAt, length, now }) };
  if (msLeft === null || msLeft <= 0 || !length) {
    return { level: remaining >= 70 ? "untapped" : remaining <= 25 ? "tight" : "pace", msLeft };
  }
  const timeLeft = Math.min(100, msLeft / length * 100);
  const spare = remaining - timeLeft;
  const ahead = forecast({ remaining, resetsAt, length, now });
  if (remaining >= 100 && spare < MARGIN)
    return { level: "untapped", msLeft, timeLeft, spare, unused: true, ...ahead };
  const level = spare >= MARGIN ? "untapped" : spare <= -MARGIN ? "tight" : "pace";
  return { level, msLeft, timeLeft, spare, ...ahead };
}
function forecast({ remaining, resetsAt, length, now = Date.now() }) {
  const reset = Date.parse(resetsAt ?? "");
  if (!Number.isFinite(remaining) || !Number.isFinite(reset) || reset <= now || !(length > 0))
    return {};
  const used = Math.max(0, 100 - remaining);
  if (used >= 100)
    return {};
  const start = reset - length;
  const elapsed = Math.min(length, Math.max(now - start, length / 10));
  const projected = used * length / elapsed;
  const runsOut = used > 0 && projected > 100 ? now + (100 - used) * elapsed / used : null;
  return { projected, runsOutAt: runsOut !== null && runsOut < reset ? Math.round(runsOut) : null };
}
var MINUTE = 60000;
function roundRunOut(ms, length) {
  const step = (length && length < DAY ? 10 : 30) * MINUTE;
  return Math.round(ms / step) * step;
}
function formatRate(perHour) {
  return String(perHour >= 10 ? Math.round(perHour) : Math.round(perHour * 10) / 10);
}
function outlook(lit, burn, length, when, now = Date.now()) {
  if (burn && Number.isFinite(burn.runsOutAt) && burn.runsOutAt > now) {
    return {
      text: `Runs out ~${when(roundRunOut(burn.runsOutAt, length))} at the recent ${formatRate(burn.perHour)}%/h`,
      warn: true,
      at: burn.runsOutAt
    };
  }
  if (Number.isFinite(lit?.runsOutAt)) {
    return { text: `Runs out ~${when(roundRunOut(lit.runsOutAt, length))} at this pace`, warn: true, at: lit.runsOutAt };
  }
  if (lit?.unused)
    return { text: "Unused so far", warn: false };
  if (!Number.isFinite(lit?.projected))
    return null;
  const unused = Math.round(100 - lit.projected);
  if (lit.level === "untapped" && unused > 0)
    return { text: `\u2248${unused}% unused at this pace`, warn: false };
  if (lit.level === "tight")
    return { text: "Lasts until the reset at this pace", warn: false };
  return null;
}
var LIGHT_LABEL = { untapped: "Untapped", pace: "On pace", tight: "Tight" };
var WINDOW_NAMES = { session: "Session", day: "Daily", week: "Weekly", month: "Monthly" };
var WEEK = 7 * DAY;
function heldResets(report, now = Date.now()) {
  const held = [];
  const claude = report?.claude;
  if (claude) {
    held.push(...pressing("claude", claude.windows, (claude.limit_resets ?? []).map((reset) => ({
      label: reset.label,
      count: reset.left ?? 1,
      total: reset.total ?? reset.left ?? 1,
      expiresAt: reset.expires_at,
      usable: !reset.paused && reset.usable_now !== false,
      paused: Boolean(reset.paused),
      status: reset.paused ? "Paused" : reset.usable_now === false ? "Can't be used right now" : null,
      needsLimit: Boolean(reset.needs_limit),
      command: "/limit-reset"
    })), now));
  }
  const codex = report?.codex;
  if (codex?.resets) {
    const items = codex.resets.items ?? [];
    const entries = items.map((item) => ({ label: item.title || "Reset credit", count: 1, expiresAt: item.expires_at }));
    const undetailed = (codex.resets.available ?? 0) - items.length;
    if (undetailed > 0)
      entries.push({ label: "Reset credit", count: undetailed, expiresAt: null });
    held.push(...pressing("codex", codex.windows, entries, now));
  }
  for (const provider of report?.others ?? []) {
    if (!(provider.resets?.available > 0))
      continue;
    const windows = (provider.windows ?? []).map((entry) => ({
      ...entry,
      label: [WINDOW_NAMES[entry.kind] ?? entry.kind, entry.scope].filter(Boolean).join(" \xB7 "),
      length: windowLength(entry.kind)
    }));
    held.push(...pressing(provider.id, windows, [{
      label: "Reset credits",
      count: provider.resets.available,
      expiresAt: provider.resets.expires_at
    }], now));
  }
  const expiry = (entry) => entry.msLeft ?? Infinity;
  return held.sort((a, b) => Number(Boolean(b.urgent)) - Number(Boolean(a.urgent)) || expiry(a) - expiry(b));
}
function isWeeklyLow(weekly) {
  if (!weekly || !Number.isFinite(weekly.msLeft) || weekly.msLeft <= 0)
    return false;
  return weekly.level === "tight" || weekly.remaining <= (weekly.msLeft < CREDIT_SOON ? 25 : 30);
}
function pickBindingWeekly(list) {
  if (!list.length)
    return null;
  return [...list].sort((a, b) => a.remaining - b.remaining || (a.spare ?? 0) - (b.spare ?? 0))[0];
}
function pressing(provider, windows, entries, now) {
  const limits = (windows ?? []).map((entry) => {
    const length = entry.length ?? windowLength(entry.label);
    return {
      label: entry.label,
      resetsAt: entry.resets_at,
      length,
      remaining: 100 - Math.round(entry.used_percent),
      ...light({ remaining: 100 - Math.round(entry.used_percent), resetsAt: entry.resets_at, length, now })
    };
  });
  const activeWeeks = limits.filter((limit) => limit.length === WEEK && Date.parse(limit.resetsAt ?? "") > now);
  const weekly = pickBindingWeekly(activeWeeks);
  const weekEnds = weekly ? Date.parse(weekly.resetsAt) : null;
  const saveForSoonWeekly = weekly && isWeeklyLow(weekly) && weekly.msLeft < WAIT_SOON;
  const lowWeekly = weekly && isWeeklyLow(weekly) && weekly.msLeft >= CREDIT_SOON;
  return entries.map((entry) => {
    const expiry = Date.parse(entry.expiresAt ?? "");
    const msLeft = Number.isFinite(expiry) ? expiry - now : null;
    const usable = entry.usable ?? true;
    const expiresBeforeWeekly = msLeft !== null && weekEnds !== null && expiry <= weekEnds;
    const lastChanceGated = Boolean(entry.needsLimit) && usable && msLeft !== null && weekEnds !== null && expiry > weekEnds && expiry - weekEnds < WAIT_SOON;
    const tight = limits.find((limit) => limit.level === "tight" && !(!expiresBeforeWeekly && !lastChanceGated && saveForSoonWeekly && limit.length === WEEK));
    const urgent = !usable ? null : tight ? "tight" : lowWeekly ? "lowWeekly" : msLeft !== null && msLeft <= CREDIT_SOON ? "expiring" : expiresBeforeWeekly ? "lastWeek" : null;
    return {
      provider,
      total: entry.count,
      status: null,
      paused: false,
      needsLimit: false,
      command: null,
      ...entry,
      usable,
      msLeft,
      urgent,
      tightLimit: urgent === "tight" ? tight.label : null
    };
  }).filter((entry) => entry.msLeft === null || entry.msLeft > 0);
}
function windowOfLength(report, provider, group, targetLength, now) {
  const fromWindows = (entries) => {
    const matches = [];
    for (const entry of entries ?? []) {
      const label = entry.label ?? entry.kind;
      const length = windowLength(label);
      if (length !== targetLength)
        continue;
      const remaining = Number.isFinite(entry.remaining_percent) ? entry.remaining_percent : 100 - Math.round(entry.used_percent);
      matches.push({ label, remaining, ...light({ remaining, resetsAt: entry.resets_at, length, now }) });
    }
    const active = matches.filter((w) => Number.isFinite(w.msLeft) && w.msLeft > 0);
    return pickBindingWeekly(active) ?? matches[0] ?? null;
  };
  if (provider === "Claude" || provider === "claude")
    return fromWindows(report?.claude?.windows);
  if (provider === "Codex" || provider === "codex")
    return fromWindows(report?.codex?.windows);
  if (provider === "Antigravity" || provider === "antigravity") {
    const groups = report?.antigravity?.groups ?? [];
    if (group) {
      const match = groups.find((entry) => entry.name === group);
      return fromWindows(match?.buckets);
    }
    for (const entry of groups) {
      const found = fromWindows(entry?.buckets);
      if (found && Number.isFinite(found.msLeft) && found.msLeft > 0)
        return found;
    }
    return fromWindows(groups[0]?.buckets);
  }
  const other = (report?.others ?? []).find((entry) => entry.id === provider || entry.name === provider);
  return fromWindows(other?.windows);
}
function weeklyFor(report, provider, group, now) {
  return windowOfLength(report, provider, group, WEEK, now);
}
function sessionFor(report, provider, group, now) {
  return windowOfLength(report, provider, group, 5 * HOUR, now);
}
function providerKey(provider) {
  const s = String(provider ?? "").toLowerCase();
  if (s === "claude")
    return "claude";
  if (s === "codex")
    return "codex";
  if (s === "antigravity")
    return "antigravity";
  return s;
}
function planResetsFor(report, provider, now = Date.now()) {
  const id = providerKey(provider);
  const expiry = (entry) => entry.msLeft ?? Infinity;
  return heldResets(report, now).filter((entry) => entry.provider === id && !entry.paused && (entry.usable || entry.needsLimit)).sort((a, b) => expiry(a) - expiry(b));
}
function surplusExpiring(planResets, weekly) {
  if (!weekly || !Number.isFinite(weekly.msLeft) || weekly.msLeft <= 0)
    return null;
  const total = planResets.reduce((sum, entry) => sum + entry.count, 0);
  if (total <= 1)
    return null;
  let cumulative = 0;
  for (const entry of planResets) {
    if (entry.msLeft === null)
      continue;
    cumulative += entry.count;
    const refreshes = entry.msLeft < weekly.msLeft ? 0 : 1 + Math.floor((entry.msLeft - weekly.msLeft) / WEEK);
    if (cumulative > 1 && cumulative > refreshes) {
      return planResets.find((r) => r.msLeft !== null) ?? entry;
    }
  }
  return null;
}
function weeklyScopeLabel(weekly) {
  const label = String(weekly?.label ?? "").trim();
  if (!label || /^(7\s*d\s+)?weekly(\s+limit(\s+remaining)?)?$/i.test(label))
    return "weekly";
  return label;
}
function suggestionForSessionLock(session, planResets, weekly = null) {
  const resets = planResets.reduce((sum, entry) => sum + entry.count, 0);
  const expiring = planResets.find((entry) => entry.msLeft !== null && entry.msLeft <= session.msLeft) ?? surplusExpiring(planResets, weekly);
  if (expiring) {
    return {
      kind: "reset",
      level: "reset",
      text: session.remaining > 0 ? `Use up remaining 5h session (${Math.round(session.remaining)}% left), then use a reset (expires in ${duration(expiring.msLeft)})` : `Use a reset before it expires in ${duration(expiring.msLeft)}`
    };
  }
  if (session.msLeft < HOUR || resets <= 1) {
    return {
      kind: "wait",
      level: "pace",
      text: resets > 0 ? `Save the reset: Wait for 5h refresh in ${duration(session.msLeft)}` : `Wait for 5h refresh in ${duration(session.msLeft)}`
    };
  }
  return {
    kind: "wait",
    level: "pace",
    text: `Wait for 5h refresh in ${duration(session.msLeft)} (or redeem 1 reset if urgent)`
  };
}
function suggestionForWeekly(weekly, session, planResets, resetNoun) {
  const resets = planResets.reduce((sum, entry) => sum + entry.count, 0);
  const scope = weeklyScopeLabel(weekly);
  const directExpiring = planResets.find((entry) => entry.msLeft !== null && entry.msLeft <= weekly.msLeft);
  const expiring = directExpiring ?? surplusExpiring(planResets, weekly);
  const lastChance = planResets.find((entry) => entry.needsLimit && entry.usable && entry.msLeft !== null && entry.msLeft > weekly.msLeft && entry.msLeft - weekly.msLeft < WAIT_SOON);
  if (isWeeklyLow(weekly)) {
    if (resets > 0) {
      if (expiring) {
        return {
          kind: "reset",
          level: "reset",
          text: weekly.remaining > 0 ? `Use up remaining ${scope} (${Math.round(weekly.remaining)}% left), then use a reset (expires in ${duration(expiring.msLeft)})` : `Use a reset before it expires in ${duration(expiring.msLeft)}`
        };
      }
      if (lastChance) {
        return {
          kind: "reset",
          level: "reset",
          text: `Last chance: use a reset before ${scope} refreshes (expires in ${duration(lastChance.msLeft)})`
        };
      }
      if (weekly.msLeft < WAIT_SOON || weekly.msLeft < CREDIT_SOON && resets === 1) {
        return {
          kind: "wait",
          level: "pace",
          text: `Save the reset: Wait for ${scope} reset in ${duration(weekly.msLeft)}`
        };
      }
      return {
        kind: "reset",
        level: "reset",
        text: weekly.remaining > 0 ? `Use up remaining ${scope} (${Math.round(weekly.remaining)}% left), then use a reset` : "Use a reset"
      };
    }
    return {
      kind: "pace",
      level: "tight",
      text: weekly.remaining > 0 ? `Stay steady on ${scope} (${Math.round(weekly.remaining)}% left \xB7 resets in ${duration(weekly.msLeft)})` : `Wait for ${scope} reset in ${duration(weekly.msLeft)}`
    };
  }
  if (session && Number.isFinite(session.msLeft) && session.msLeft > 0 && session.remaining <= 10) {
    return suggestionForSessionLock(session, planResets, weekly);
  }
  if (resets > 0) {
    if (directExpiring) {
      return {
        kind: "reset",
        level: "reset",
        text: `Use up remaining ${scope} (${Math.round(weekly.remaining)}% left), then use a reset (expires in ${duration(directExpiring.msLeft)})`
      };
    }
    return {
      kind: "reset",
      level: "untapped",
      text: weekly.level === "pace" ? `Aggressively use; you are on pace ${scope === "weekly" ? "weekly" : `on ${scope}`} but you have ${resetNoun} available` : `Aggressively use; ${scope} is untapped and you have ${resetNoun} available`
    };
  }
  if (weekly.level === "untapped") {
    return { kind: "use", level: "untapped", text: `Untapped: use remaining ${scope} allowance` };
  }
  return { kind: "pace", level: "pace", text: "On pace" };
}
function suggestionForWindows(rawWindows, planResets, resetNoun, now) {
  const resets = planResets.reduce((sum, entry) => sum + entry.count, 0);
  if (rawWindows.length === 0 && resets === 0)
    return null;
  const lit = rawWindows.map((w) => ({ ...w, ...light({ ...w, now }) }));
  const lockedSession = lit.find((w) => w.length === 5 * HOUR && Number.isFinite(w.msLeft) && w.msLeft > 0 && w.remaining <= 10);
  if (lockedSession) {
    return suggestionForSessionLock(lockedSession, planResets);
  }
  if (resets > 0) {
    return { kind: "reset", level: "untapped", text: `Aggressively use; you have ${resetNoun} available` };
  }
  if (lit.some((w) => w.level === "tight")) {
    return { kind: "pace", level: "tight", text: "Stay steady on allowance" };
  }
  if (lit.some((w) => w.level === "untapped" && Number.isFinite(w.msLeft) && w.msLeft > 0)) {
    return { kind: "use", level: "untapped", text: "Untapped: use remaining allowance" };
  }
  return { kind: "pace", level: "pace", text: "On pace" };
}
function providerSuggestion(report, id, now = Date.now()) {
  const planResets = planResetsFor(report, id, now);
  const resets = planResets.reduce((sum, entry) => sum + entry.count, 0);
  const resetNoun = `${resets} reset${resets === 1 ? "" : "s"}`;
  if (id === "antigravity" || id === "Antigravity") {
    const groups = report?.antigravity?.groups ?? [];
    const results = groups.map((group) => {
      const weekly = weeklyFor(report, "antigravity", group.name, now);
      const session = sessionFor(report, "antigravity", group.name, now);
      const base = weekly && Number.isFinite(weekly.msLeft) && weekly.msLeft > 0 ? suggestionForWeekly(weekly, session, [], resetNoun) : suggestionForWindows((group.buckets ?? []).map((b) => ({
        remaining: b.remaining_percent,
        resetsAt: b.resets_at,
        length: windowLength(b.label)
      })), [], resetNoun, now);
      return base ? { group: group.name, ...base } : null;
    }).filter(Boolean);
    return results.length ? results : null;
  }
  const weekly = weeklyFor(report, id, null, now);
  const session = sessionFor(report, id, null, now);
  if (weekly && Number.isFinite(weekly.msLeft) && weekly.msLeft > 0) {
    return suggestionForWeekly(weekly, session, planResets, resetNoun);
  }
  const rawWindows = id === "claude" || id === "codex" ? (report?.[id]?.windows ?? []).map((w) => ({
    remaining: 100 - Math.round(w.used_percent),
    resetsAt: w.resets_at,
    length: windowLength(w.label)
  })) : ((report?.others ?? []).find((p) => p.id === id)?.windows ?? []).map((w) => ({
    remaining: 100 - Math.round(w.used_percent),
    resetsAt: w.resets_at,
    length: windowLength(w.kind)
  }));
  return suggestionForWindows(rawWindows, planResets, resetNoun, now);
}
function resetNote(entry) {
  const why = entry.status ?? (entry.urgent === "tight" ? `${entry.tightLimit} is tight` : entry.urgent === "lowWeekly" ? "Weekly is low \xB7 consider using a reset" : entry.urgent === "expiring" ? "Use it or lose it" : entry.urgent === "lastWeek" ? "Last week to use it" : entry.needsLimit ? "Use it at a limit" : "");
  const expires = Number.isFinite(entry.msLeft) ? `expires in ${duration(entry.msLeft)}` : "";
  return [why, expires].filter(Boolean).join(" \xB7 ");
}

// src/history/burndown.ts
var MINUTE2 = 60000;
var HOUR2 = 60 * MINUTE2;
var DAY2 = 24 * HOUR2;
var WEEK2 = 7 * DAY2;
var DORMANT_GAP_MS = DORMANT_POLL_INTERVAL_MS + 15 * MINUTE2;
var BUCKETS = 180;
var round = (value) => Math.round(value * 10) / 10;
function accountId(account) {
  return account ? createHash3("sha256").update(account).digest("hex").slice(0, 10) : undefined;
}
function accountNames(report) {
  const names = new Map;
  for (const provider of [report?.claude, report?.codex, report?.antigravity, ...report?.others ?? []]) {
    const id = accountId(provider?.account);
    if (id)
      names.set(id, provider.account);
  }
  return names;
}
function labelAccounts(charts, names) {
  const accounts = new Map;
  for (const b of charts) {
    if (!accounts.has(b.provider))
      accounts.set(b.provider, new Set);
    accounts.get(b.provider).add(b.account);
  }
  return charts.map((b) => {
    if ((accounts.get(b.provider)?.size ?? 0) < 2)
      return b;
    return { ...b, accountLabel: b.account && names.get(b.account) || "Another account" };
  });
}
function reportedCharts(charts, report) {
  const active = new Map;
  const providers = [
    ["claude", report?.claude?.account],
    ["codex", report?.codex?.account],
    ["antigravity", report?.antigravity?.account],
    ...(report?.others ?? []).map((p) => [p.id, p.account])
  ];
  for (const [provider, account] of providers) {
    const id = accountId(account);
    if (!id)
      continue;
    if (!active.has(provider))
      active.set(provider, new Set);
    active.get(provider).add(id);
  }
  return charts.filter((chart) => !chart.account || !active.has(chart.provider) || active.get(chart.provider).has(chart.account));
}
function samplesFrom(report) {
  const samples = [];
  const add = (p, account, sample) => {
    const a = accountId(account);
    samples.push({ p, ...a ? { a } : {}, ...sample });
  };
  for (const [id, provider] of [["claude", report.claude], ["codex", report.codex]]) {
    for (const w of provider?.windows ?? []) {
      add(id, provider.account, { w: w.label, left: round(100 - w.used_percent), reset: w.resets_at ?? null });
    }
  }
  for (const group of report.antigravity?.groups ?? []) {
    for (const b of group.buckets ?? []) {
      add("antigravity", report.antigravity.account, { g: group.name, w: b.label, left: round(b.remaining_percent), reset: b.resets_at ?? null });
    }
  }
  for (const provider of report.others ?? []) {
    for (const w of provider.windows ?? []) {
      add(provider.id, provider.account, {
        ...w.scope ? { g: w.scope } : {},
        w: w.kind,
        left: round(100 - w.used_percent),
        reset: w.resets_at ?? null
      });
    }
  }
  return samples.filter((s) => Number.isFinite(s.left));
}
function recordReport(report, file = historyFile()) {
  const readAt = report.read_at;
  if (!readAt)
    return;
  const providers = new Map;
  for (const sample of samplesFrom(report)) {
    const t = readAt[sample.p];
    if (typeof t !== "number" || !Number.isFinite(t) || t <= 0)
      continue;
    const samples = providers.get(sample.p);
    if (samples)
      samples.push(sample);
    else
      providers.set(sample.p, [sample]);
  }
  if (!providers.size)
    return;
  const db = openHistoryDatabase(file);
  try {
    const insert = db.query(`
      INSERT INTO allowance_readings (provider, read_at, samples) VALUES (?, ?, ?)
      ON CONFLICT (provider, read_at) DO NOTHING
    `);
    db.transaction(() => {
      for (const [provider, samples] of providers) {
        insert.run(provider, readAt[provider], JSON.stringify(samples));
      }
    }).immediate();
  } finally {
    db.close();
  }
}
function readHistory(file = historyFile(), since = 0) {
  if (!existsSync5(file))
    return [];
  const db = openHistoryDatabase(file, true);
  try {
    if (!db.query("SELECT 1 FROM sqlite_schema WHERE name = 'allowance_readings'").get())
      return [];
    const rows = db.query("SELECT read_at AS t, samples FROM allowance_readings WHERE read_at >= ? ORDER BY read_at, rowid").all(since);
    const entries = [];
    for (const { t, samples } of rows) {
      const parsed = JSON.parse(samples);
      const last = entries.at(-1);
      if (last?.t === t)
        last.s.push(...parsed);
      else
        entries.push({ t, s: parsed });
    }
    return entries;
  } finally {
    db.close();
  }
}
var windowOf = (s) => s.p === "antigravity" ? windowLength(s.w) ?? s.w : s.w;
var limitOf = (s) => `${s.p}\x00${s.g ?? ""}\x00${windowOf(s)}`;
var ROLLING = MINUTE2;
var CHARTED = new Set([5 * HOUR2, WEEK2]);
var charted = (s, length) => CHARTED.has(length) || length === DAY2 && s.p === "openrouter";
function readBurndowns(file = historyFile(), now = Date.now()) {
  return burndowns(readHistory(file, now - WEEK2 - DAY2), now);
}
function burndowns(entries, now = Date.now()) {
  const accounts = new Map;
  for (const entry of entries) {
    for (const s of entry.s) {
      if (!s.a)
        continue;
      if (!accounts.has(limitOf(s)))
        accounts.set(limitOf(s), new Set);
      accounts.get(limitOf(s)).add(s.a);
    }
  }
  const accountOf = (s) => {
    if (s.a)
      return s.a;
    const known = accounts.get(limitOf(s));
    return known?.size === 1 ? [...known][0] : "";
  };
  const series = new Map;
  for (const entry of entries) {
    for (const s of entry.s) {
      const key = `${limitOf(s)}\x00${accountOf(s)}`;
      if (!series.has(key))
        series.set(key, []);
      series.get(key).push({ t: entry.t, s });
    }
  }
  const result = [];
  const latestRead = new Map;
  for (const readings of series.values()) {
    const { t, s } = readings.at(-1);
    const key = `${s.p}\x00${accountOf(s)}`;
    latestRead.set(key, Math.max(latestRead.get(key) ?? 0, t));
  }
  for (const readings of series.values()) {
    const latest = readings.at(-1);
    if (now - latest.t > DAY2)
      continue;
    if (latest.t < latestRead.get(`${latest.s.p}\x00${accountOf(latest.s)}`))
      continue;
    const length = windowLength(latest.s.w);
    if (!length || !charted(latest.s, length))
      continue;
    const parsed = Date.parse(latest.s.reset ?? "");
    const quoted = parsed > 0 ? parsed : NaN;
    const rolling = latest.s.left >= 100 && quoted >= latest.t + length - ROLLING;
    const reset = rolling ? NaN : quoted;
    const unstarted = !Number.isFinite(reset) && latest.s.left >= 100;
    const end = Number.isFinite(reset) ? reset : unstarted ? now + length : now;
    const start = end - length;
    const inWindow = unstarted ? [] : readings.filter((r) => r.t >= start && r.t <= end);
    const account = accountOf(latest.s);
    result.push({
      provider: latest.s.p,
      ...account ? { account } : {},
      ...latest.s.g ? { group: latest.s.g } : {},
      label: latest.s.w,
      length,
      start,
      end,
      left: latest.s.left,
      reset: Number.isFinite(reset) ? latest.s.reset : null,
      runs: unstarted ? [[start, start, latest.s.left]] : runs(inWindow.map((r) => [r.t, r.s.left]), length, Math.min(now, end))
    });
  }
  return result;
}
function runs(readings, length, until) {
  const slice = length / BUCKETS;
  const gap = Math.max(DORMANT_GAP_MS, 3 * slice);
  const thinned = [];
  for (const reading of readings) {
    const last = thinned.at(-1);
    if (last && Math.floor(last[0] / slice) === Math.floor(reading[0] / slice))
      thinned[thinned.length - 1] = reading;
    else
      thinned.push(reading);
  }
  const out = [];
  thinned.forEach(([t, left], i) => {
    const next = thinned[i + 1]?.[0] ?? until;
    const to = next - t <= gap ? Math.max(next, t) : t + slice;
    const prev = out.at(-1);
    if (prev && prev[1] === t && prev[2] === left)
      prev[1] = to;
    else
      out.push([t, to, left]);
  });
  return out;
}
var BURN_KEEP_MS = 90 * MINUTE2;
var BURN_MIN_SPAN_MS = 20 * MINUTE2;
var BURN_MIN_DROP = 2;
var BURN_HORIZON_MS = 8 * HOUR2;
var RESET_JUMP = 3;
var RESET_JITTER_MS = 3 * HOUR2;
var sampleKey = (s) => [s.p, s.a ?? "", s.g ?? "", s.w].join("\x00");
function burnRate(readings, now = Date.now()) {
  const latest = readings.at(-1);
  if (!latest)
    return null;
  const reset = Date.parse(latest.reset ?? "");
  const sameWindow = (r) => {
    const other = Date.parse(r.reset ?? "");
    return !Number.isFinite(reset) || !Number.isFinite(other) || Math.abs(other - reset) <= RESET_JITTER_MS;
  };
  let recent = readings.filter((r) => r.t >= latest.t - BURN_KEEP_MS && r.t <= latest.t && sameWindow(r));
  let from = 0;
  for (let i = 1;i < recent.length; i++)
    if (recent[i].left - recent[i - 1].left >= RESET_JUMP)
      from = i;
  recent = recent.slice(from);
  const current = Math.min(...recent.map((r) => r.left));
  if (!(current > 0))
    return null;
  let base = null;
  for (const r of recent)
    if (latest.t - r.t >= BURN_MIN_SPAN_MS)
      base = r;
  if (!base || base.left - current < BURN_MIN_DROP)
    return null;
  const perHour = (base.left - current) / ((latest.t - base.t) / HOUR2);
  const msLeft = current / perHour * HOUR2;
  if (msLeft > BURN_HORIZON_MS)
    return null;
  const runsOutAt = Math.round(latest.t + msLeft);
  if (runsOutAt <= now || Number.isFinite(reset) && runsOutAt >= reset)
    return null;
  return { perHour: round(perHour), runsOutAt };
}
function burnRates(entries, now = Date.now()) {
  const series = new Map;
  for (const entry of entries) {
    if (entry.t < now - BURN_KEEP_MS - DORMANT_GAP_MS)
      continue;
    for (const s of entry.s) {
      const key = sampleKey(s);
      if (!series.has(key))
        series.set(key, []);
      series.get(key).push({ t: entry.t, left: s.left, reset: s.reset });
    }
  }
  const rates = new Map;
  for (const [key, readings] of series) {
    const burn = burnRate(readings.sort((a, b) => a.t - b.t), now);
    if (burn)
      rates.set(key, burn);
  }
  return rates;
}
function chartBurns(charts, entries, now = Date.now()) {
  const rates = burnRates(entries, now);
  if (!rates.size)
    return charts;
  return charts.map((chart) => {
    const burn = rates.get(sampleKey({ p: chart.provider, a: chart.account, g: chart.group, w: chart.label }));
    return burn ? { ...chart, burn } : chart;
  });
}
function withBurns(report, entries, now = Date.now()) {
  if (!report)
    return report;
  const rates = burnRates(entries, now);
  if (!rates.size)
    return report;
  const find = (p, account, g, w) => rates.get(sampleKey({ p, a: accountId(account), ...g ? { g } : {}, w }));
  const put = (w, burn) => burn ? { ...w, burn } : w;
  const next = { ...report };
  for (const id of ["claude", "codex"]) {
    const provider = report[id];
    if (provider?.windows) {
      next[id] = { ...provider, windows: provider.windows.map((w) => put(w, find(id, provider.account, null, w.label))) };
    }
  }
  const agy = report.antigravity;
  if (agy?.groups) {
    next.antigravity = { ...agy, groups: agy.groups.map((group) => ({
      ...group,
      buckets: (group.buckets ?? []).map((b) => put(b, find("antigravity", agy.account, group.name, b.label)))
    })) };
  }
  next.others = (report.others ?? []).map((p) => ({
    ...p,
    windows: (p.windows ?? []).map((w) => put(w, find(p.id, p.account, w.scope, w.kind)))
  }));
  return next;
}

// src/usage-summary.ts
var SHORT_NAMES = {
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  antigravity: "AGY",
  grok: "Grok",
  copilot: "Copilot",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM"
};
function openRouterPart(report, always) {
  const p = report.others?.find((entry) => entry.id === "openrouter");
  const day = p?.windows.find((w) => w.kind === "day");
  if (!p || p.problem || !day)
    return null;
  if (!always && day.used_percent <= 0)
    return null;
  return { id: "openrouter", name: SHORT_NAMES.openrouter, remaining: Math.max(0, 100 - Math.round(day.used_percent)), span: "day" };
}
function summaryParts(report) {
  const parts = [];
  if (report.claude) {
    const s = report.claude.windows.find((w) => w.label.includes("5h")) ?? report.claude.windows[0];
    if (s) {
      parts.push({ id: "claude", name: "Claude", remaining: Math.max(0, 100 - Math.round(s.used_percent)) });
    }
  }
  if (report.codex) {
    const s = report.codex.windows.find((w) => w.label.includes("5h")) ?? report.codex.windows[0];
    if (s) {
      parts.push({ id: "codex", name: "Codex", remaining: Math.max(0, 100 - Math.round(s.used_percent)) });
    }
  }
  if (report.antigravity) {
    const rows = [];
    for (const g of report.antigravity.groups || []) {
      const values = (g.buckets || []).filter((b) => b.label.includes("5h") || b.label.includes("Five Hour")).map((b) => b.remaining_percent);
      if (values.length > 0)
        rows.push({ group: g.name, remaining: Math.max(...values) });
    }
    for (const row of rows) {
      parts.push({
        id: "antigravity",
        name: rows.length > 1 ? `AGY ${row.group}` : "AGY",
        remaining: row.remaining,
        ...rows.length > 1 ? { group: row.group } : {}
      });
    }
  }
  if (parts.length > 0) {
    const openrouter = openRouterPart(report, false);
    if (openrouter)
      parts.push(openrouter);
  }
  if (parts.length === 0 && report.others?.length) {
    for (const p of report.others) {
      const name = SHORT_NAMES[p.id] ?? p.id.charAt(0).toUpperCase() + p.id.slice(1);
      if (p.problem === "expired") {
        parts.push({ id: p.id, name, remaining: null, note: "auth expired" });
        continue;
      }
      if (p.id === "openrouter") {
        const openrouter = openRouterPart(report, true);
        if (openrouter)
          parts.push(openrouter);
        continue;
      }
      const sessionWindow = p.windows.find((w) => w.kind === "session") ?? p.windows[0];
      if (!sessionWindow)
        continue;
      parts.push({ id: p.id, name, remaining: Math.max(0, 100 - Math.round(sessionWindow.used_percent)) });
    }
  }
  return parts;
}
function formatSummary(parts) {
  return parts.map((part) => part.note ? `${part.name}: ${part.note}` : `${part.name} ${part.remaining}%`).join(" \xB7 ");
}

// herdr-app/mods/usage-monitor/contract.js
var CONTRACT_VERSION = 1;
var CONSUMER_TTL_MS = 3 * 60000;
var LIGHTS = { untapped: "untapped", pace: "on-pace", tight: "tight" };
function windowKind(text) {
  const s = String(text ?? "").toLowerCase();
  if (/\b5\s*h\b|five[\s-]hour/.test(s))
    return "5h";
  if (/\b7\s*d\b|week/.test(s))
    return "weekly";
  if (/\b24\s*h\b|\bday\b|daily/.test(s))
    return "daily";
  if (/month/.test(s))
    return "monthly";
  return "other";
}
var finite = (value) => Number.isFinite(value) ? value : null;
var isPct = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
var slug = (text) => String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
var validBurn = (burn) => Number.isFinite(burn?.perHour) && Number.isFinite(burn?.runsOutAt) ? { perHour: burn.perHour, runsOutAt: burn.runsOutAt } : null;
function contractWindow(label, leftPct, resetsAt, kindText, now, burn = null) {
  const left = Math.max(0, Math.min(100, Number(leftPct)));
  const reset = Date.parse(resetsAt ?? "");
  const lengthMs = windowLength(kindText);
  return {
    kind: windowKind(kindText),
    label: String(label || kindText || "Limit"),
    leftPct: left,
    resetsAt: Number.isFinite(reset) ? new Date(reset).toISOString() : null,
    lengthMs,
    light: LIGHTS[light({ remaining: left, resetsAt, length: lengthMs, now }).level] ?? null,
    ...validBurn(burn) ? { burn: validBurn(burn) } : {}
  };
}
var usedWindows = (list, now) => (list ?? []).filter((w) => isPct(w?.used_percent)).map((w) => contractWindow(w.label, 100 - Number(w.used_percent), w.resets_at, w.label, now, w.burn));
function claudeResets(claude) {
  return (claude.limit_resets ?? []).map((reset, i) => ({
    id: String(reset.id ?? `reset-${i + 1}`),
    label: String(reset.label ?? "Limit reset"),
    count: reset.left ?? 1,
    expiresAt: reset.expires_at ?? null,
    usableNow: !reset.paused && reset.usable_now !== false
  }));
}
function codexResets(codex) {
  const items = codex.resets?.items ?? [];
  const held = items.map((item, i) => ({
    id: String(item.id ?? `credit-${i + 1}`),
    label: String(item.title || "Reset credit"),
    count: 1,
    expiresAt: item.expires_at ?? null,
    usableNow: true
  }));
  const undetailed = (codex.resets?.available ?? 0) - items.length;
  if (undetailed > 0)
    held.push({ id: "credits", label: "Reset credit", count: undetailed, expiresAt: null, usableNow: true });
  return held;
}
function windowsContract(report, now = Date.now(), checkedAt = now) {
  const pools = [];
  if (report && typeof report === "object") {
    const readAt = (key) => report.read_at ? finite(report.read_at[key]) : finite(report.timestamp);
    const ttlMs = (key) => finite(report.ttl?.[key]) ?? finite(report.ttl?.others);
    const common = (key, p) => ({
      provider: key,
      account: p.account || null,
      plan: p.plan || null,
      readAt: readAt(key),
      ttlMs: ttlMs(key)
    });
    if (report.claude?.windows) {
      pools.push({
        id: "claude",
        ...common("claude", report.claude),
        windows: usedWindows(report.claude.windows, now),
        heldResets: claudeResets(report.claude)
      });
    }
    if (report.codex?.windows) {
      pools.push({
        id: "codex",
        ...common("codex", report.codex),
        windows: usedWindows(report.codex.windows, now),
        heldResets: codexResets(report.codex)
      });
    }
    const agy = report.antigravity;
    for (const group of agy?.groups ?? []) {
      pools.push({
        id: `antigravity/${slug(group.name)}`,
        ...common("antigravity", { account: agy.account, plan: agy.tier }),
        name: group.name,
        models: String(group.models ?? "").split(",").map((m) => m.trim()).filter(Boolean),
        windows: (group.buckets ?? []).filter((b) => isPct(b?.remaining_percent)).map((b) => contractWindow(b.label, Number(b.remaining_percent), b.resets_at, b.label, now, b.burn))
      });
    }
    for (const p of report.others ?? []) {
      if (!p?.id || !Array.isArray(p.windows))
        continue;
      pools.push({
        id: p.id,
        ...common(p.id, p),
        windows: p.windows.filter((w) => isPct(w?.used_percent)).map((w) => contractWindow([w.kind, w.scope].filter(Boolean).join(" \xB7 "), 100 - Number(w.used_percent), w.resets_at, w.kind, now, w.burn)),
        heldResets: p.resets?.available > 0 ? [{ id: "credits", label: "Reset credits", count: p.resets.available, expiresAt: p.resets.expires_at ?? null, usableNow: true }] : []
      });
    }
  }
  const times = pools.map((p) => p.readAt).filter((t) => t !== null);
  return {
    version: CONTRACT_VERSION,
    readAt: times.length ? Math.max(...times) : finite(report?.timestamp) ?? 0,
    checkedAt,
    pools
  };
}

// herdr-app/mods/usage-monitor/text-report.js
var DEFAULT_WIDTH = 40;
var MIN_WIDTH = 28;
var MAX_WIDTH = 120;
var GRAPH_ROWS = 5;
var GUTTER = 4;
var NAMES = {
  claude: "Claude",
  codex: "Codex",
  antigravity: "Antigravity",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
  grok: "Grok",
  opencode: "OpenCode",
  openrouter: "OpenRouter",
  nvidia: "NVIDIA NIM"
};
var LIGHT_WORD = { untapped: "untapped", "on-pace": "on pace", tight: "tight" };
var ORDER = ["claude", "codex", "antigravity"];
var shortLabel = (label) => WINDOW_NAMES[label] ?? String(label).replace(/\s+limit remaining$/i, "");
var DAY3 = 86400000;
var MONTHS2 = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
var clock = (t) => {
  const d = new Date(t);
  return `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")} ${d.getHours() < 12 ? "AM" : "PM"}`;
};
var day2 = (t) => `${MONTHS2[new Date(t).getMonth()]} ${new Date(t).getDate()}`;
var providerName = (id) => NAMES[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
function bar(pct, cells) {
  const filled = Math.max(0, Math.min(cells, Math.round(pct / 100 * cells)));
  return `[${"#".repeat(filled)}${"-".repeat(cells - filled)}]`;
}
function clampWidth(width) {
  const n = Math.round(Number(width));
  return Number.isFinite(n) ? Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, n)) : DEFAULT_WIDTH;
}
function wrap(text, width, indent = "") {
  const lines = [];
  let line = "";
  const room = Math.max(1, width - indent.length);
  const words = String(text).split(/\s+/).filter(Boolean).flatMap((word) => word.match(new RegExp(`.{1,${room}}`, "g")) ?? []);
  for (const word of words) {
    const prefix = lines.length ? indent : "";
    if (line && prefix.length + line.length + 1 + word.length > width) {
      lines.push(prefix + line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line)
    lines.push((lines.length ? indent : "") + line);
  return lines;
}
function resetText(resetsAt, now) {
  const at = Date.parse(resetsAt ?? "");
  if (!(at > 0))
    return "";
  const ms = at - now;
  return ms > 0 ? `resets in ${duration(ms)} \xB7 ${localTime(at, false, new Date(now))}` : "reset due";
}
function windowLines(w, width, now) {
  const lightWord = LIGHT_WORD[w.light];
  const pct = `${Math.round(w.leftPct)}%`.padStart(4);
  const head = `${shortLabel(w.label)}${lightWord ? ` \xB7 ${lightWord}` : ""}`;
  const lines = wrap(head, width - 2, "    ").map((l, i) => i ? l : `  ${l}`);
  lines.push(`  ${bar(w.leftPct, Math.max(6, width - 2 - 2 - 5))} ${pct}`);
  const reset = resetText(w.resetsAt, now);
  if (reset)
    lines.push(...wrap(reset, width - 4, "    ").map((l, i) => i ? l : `    ${l}`));
  const lit = light({ remaining: w.leftPct, resetsAt: w.resetsAt, length: w.lengthMs, now });
  const ahead = outlook(lit, w.burn, w.lengthMs, (t) => localTime(t, false, new Date(now)), now);
  if (ahead) {
    const text = `${ahead.warn ? "! " : ""}${ahead.text.charAt(0).toLowerCase()}${ahead.text.slice(1)}`;
    lines.push(...wrap(text, width - 4, "    ").map((l, i) => i ? l : `    ${l}`));
  }
  return lines;
}
function suggestionLines(report, provider, group, width) {
  const suggestion = providerSuggestion(report, provider);
  const picked = Array.isArray(suggestion) ? suggestion.find((s) => s.group === group) ?? null : group ? null : suggestion;
  if (!picked?.text)
    return [];
  return wrap(`> ${picked.text}`, width - 2, "    ").map((l, i) => i ? l : `  ${l}`);
}
function forAccount(report, provider, account) {
  const others = report.others ?? [];
  if (!others.some((p) => p.id === provider))
    return report;
  return { ...report, others: others.filter((p) => p.id !== provider || (p.account || null) === account) };
}
function statusLines(report, now, width) {
  const contract = windowsContract(report, now);
  const lines = [];
  const seenResets = new Set;
  const accounts = new Map;
  for (const pool of contract.pools) {
    if (!accounts.has(pool.provider))
      accounts.set(pool.provider, new Set);
    accounts.get(pool.provider).add(pool.account);
  }
  for (const pool of contract.pools) {
    const base = pool.provider;
    const own = forAccount(report, base, pool.account);
    const account = accounts.get(base).size > 1 ? pool.account || "Another account" : null;
    const title = [providerName(base), pool.name, account].filter(Boolean).join(" \xB7 ");
    const plan = pool.plan ? ` (${pool.plan})` : "";
    lines.push("", ...wrap(`${title}${plan}`, width, "  "));
    const other = (own.others ?? []).find((p) => p.id === base);
    if (!pool.windows.length && !other?.notes?.length) {
      const problem = other?.problem;
      lines.push(`  ${problem === "expired" ? "Sign-in expired" : problem ?? "No limits reported"}`);
    }
    for (const w of pool.windows)
      lines.push(...windowLines(w, width, now));
    const credits = other?.credits;
    if (credits?.balance)
      lines.push(...wrap(`${credits.label || "Credits"}: ${credits.balance}`, width - 2, "    ").map((l, i) => i ? l : `  ${l}`));
    for (const note of other?.notes ?? [])
      lines.push(...wrap(`${note.label}: ${note.value}`, width - 2, "    ").map((l, i) => i ? l : `  ${l}`));
    const resetKey = `${base}\x00${pool.account ?? ""}`;
    if (!seenResets.has(resetKey)) {
      seenResets.add(resetKey);
      for (const entry of heldResets(own, now).filter((e) => e.provider === base)) {
        const label = entry.count > 1 ? `${entry.label} (${entry.count})` : entry.label;
        const note = resetNote(entry);
        lines.push(...wrap(`\u21BB ${label}${note ? ` \xB7 ${note}` : ""}`, width - 2, "    ").map((l, i) => i ? l : `  ${l}`));
      }
    }
    lines.push(...suggestionLines(own, base, pool.name ?? null, width));
  }
  return lines;
}
function valueAt(runs, t) {
  for (const [from, to, left] of runs) {
    if (t >= from && t <= to)
      return left;
  }
  return null;
}
function graphLines(chart, width, now) {
  const cols = Math.max(10, width - GUTTER);
  const span = chart.end - chart.start;
  const lightInfo = light({ remaining: chart.left, resetsAt: chart.reset, length: chart.length, now });
  const lightWord = LIGHT_LABEL[lightInfo.level]?.toLowerCase();
  const name = [providerName(chart.provider), chart.group, chart.accountLabel, shortLabel(chart.label)].filter(Boolean).join(" \xB7 ");
  const head = `${name}: ${Math.round(chart.left)}% left${lightWord ? ` \xB7 ${lightWord}` : ""}`;
  const lines = wrap(head, width, "  ");
  const values = [];
  const pace = [];
  for (let c = 0;c < cols; c++) {
    const t = chart.start + (c + 0.5) / cols * span;
    values.push(t > now ? null : valueAt(chart.runs, t));
    pace.push(100 * (1 - (t - chart.start) / span));
  }
  for (let r = 0;r < GRAPH_ROWS; r++) {
    const level = 100 - r * 100 / (GRAPH_ROWS - 1);
    const half = 50 / (GRAPH_ROWS - 1);
    const label = r === 0 ? "100" : r === GRAPH_ROWS - 1 ? "0" : level === 50 ? "50" : "";
    let row = "";
    for (let c = 0;c < cols; c++) {
      const v = values[c];
      if (v !== null && v >= level - half && (r < GRAPH_ROWS - 1 || v > 0))
        row += "#";
      else if (Math.abs(pace[c] - level) < half)
        row += ".";
      else
        row += " ";
    }
    lines.push(`${label.padStart(GUTTER - 1)}|${row.replace(/\s+$/, "")}`);
  }
  const nowCol = Math.round((now - chart.start) / span * cols);
  const axis = Array.from({ length: cols }, (_, c) => c === nowCol ? "^" : "-").join("");
  lines.push(`${" ".repeat(GUTTER - 1)}+${axis}`);
  const end = (t) => chart.length < DAY3 ? clock(t) : day2(t);
  const from = end(chart.start);
  const to = end(chart.end);
  const room = cols + 1;
  const ends = from.length + 1 + to.length <= room ? `${from}${" ".repeat(room - from.length - to.length)}${to}` : to.padStart(room).slice(-room);
  lines.push(`${" ".repeat(GUTTER - 1)}${ends}`);
  return lines;
}
var rank = (id) => ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length;
function textReport({ report, burndowns = [], now = Date.now(), width = DEFAULT_WIDTH, graph = true, provider } = {}) {
  const w = clampWidth(width);
  if (!report)
    return `Usage Monitor

No allowance readings yet. Open Herdr with Usage Monitor installed, or sign in to a supported CLI, then try again.`;
  const asked = provider ? String(provider).toLowerCase() : null;
  const only = { pi: "openrouter", nim: "nvidia" }[asked] ?? asked;
  const filtered = only ? {
    ...report,
    claude: only === "claude" ? report.claude : null,
    codex: only === "codex" ? report.codex : null,
    antigravity: only === "antigravity" || only === "agy" ? report.antigravity : null,
    others: (report.others ?? []).filter((p) => p.id === only)
  } : report;
  const status = sampleStatus(filtered, now);
  const lines = ["Usage Monitor", `${status.label}${status.stale ? " (stale)" : ""}`];
  const body = statusLines(filtered, now, w);
  if (!body.length)
    lines.push("", only ? `No readings for ${only}.` : "No providers signed in.");
  lines.push(...body);
  if (report.partial)
    lines.push("", "Some providers couldn't be read this time.");
  const charts = graph ? burndowns.filter((c) => !only || c.provider === only || only === "agy" && c.provider === "antigravity").sort((a, b) => rank(a.provider) - rank(b.provider) || a.provider.localeCompare(b.provider) || String(a.group ?? "").localeCompare(String(b.group ?? "")) || a.length - b.length) : [];
  if (charts.length) {
    lines.push("", "-".repeat(w), ...wrap("Burndown  # left  . even pace  ^ now", w));
    for (const chart of charts)
      lines.push("", ...graphLines(chart, w, now));
  }
  return lines.join(`
`);
}

// herdr-app/usage-json.ts
var DAY_MS = 24 * 60 * 60000;
var text2 = process.argv.includes("--text");
var mode = text2 ? process.argv.includes("--refresh") ? "--refresh" : undefined : process.argv[2];
function flagValue(name) {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found ? found.slice(prefix.length) : undefined;
}
if (mode === "--prompts") {
  const payload = await readPrompts({
    from: Number(flagValue("from")),
    to: Number(flagValue("to")),
    mode: flagValue("view") === "burndown" ? "burndown" : "usage",
    provider: flagValue("provider"),
    group: flagValue("group"),
    bucket: flagValue("bucket"),
    model: flagValue("model"),
    includeCache: flagValue("cache") !== "0"
  });
  console.log(JSON.stringify(payload));
  process.exit(0);
}
if (mode === "--history") {
  const cached = await getCachedReport(DAY_MS, { allowPartial: true });
  const now = Date.now();
  const burndowns = chartBurns(labelAccounts(readBurndowns(undefined, now), accountNames(cached)), readHistory(undefined, now - 2 * BURN_KEEP_MS), now);
  const activeAccounts = Object.fromEntries([
    ["claude", accountId(cached?.claude?.account)],
    ["codex", accountId(cached?.codex?.account)],
    ["antigravity", accountId(cached?.antigravity?.account)],
    ...(cached?.others ?? []).map((provider) => [provider.id, accountId(provider.account)])
  ]);
  const start = Math.min(...burndowns.map((chart) => chart.start));
  console.log(JSON.stringify({ burndowns, activeAccounts, modelUsage: readModelUsage(start, now) }));
  process.exit(0);
}
var checkPrices = () => refreshPrices().catch((error) => {
  console.warn("Could not update API prices:", error instanceof Error ? error.message : error);
});
if (mode === "--historical") {
  const now = Date.now();
  const shouldSync = flagValue("sync") === "1";
  let backfill = { pendingFiles: 0, totalFiles: 0 };
  if (shouldSync) {
    const stats = await syncModelUsage(undefined, undefined, now, { budgetMs: 3500 }).catch((error) => {
      console.warn("Couldn't sync model usage:", error instanceof Error ? error.message : error);
      return null;
    });
    await checkPrices();
    if (stats)
      backfill = { pendingFiles: stats.pendingFiles, totalFiles: stats.totalFiles };
  }
  const offsetRaw = Number(flagValue("offset") ?? "0");
  const payload = readHistorical({
    horizon: flagValue("horizon") ?? "m",
    offset: Number.isFinite(offsetRaw) ? offsetRaw : 0,
    provider: flagValue("provider") ?? "all",
    model: flagValue("model") ?? "all",
    includeCache: flagValue("cache") !== "0",
    now
  }, undefined, backfill);
  console.log(JSON.stringify(payload));
  process.exit(0);
}
if (mode !== "--cached") {
  const prices = checkPrices();
  await syncModelUsage().catch((error) => {
    console.warn("Couldn't sync model usage:", error instanceof Error ? error.message : error);
  });
  await prices;
}
var force = mode === "--refresh";
var now = Date.now();
var activity = latestModelActivity();
var recent = async () => {
  const cached = await getCachedReport(DAY_MS, { allowPartial: true, now });
  if (!cached?.read_at || Object.keys(cached.read_at).length === 0)
    return null;
  const limits = await getRateLimitsAsync();
  const plan = planProviderRefreshes(cached, {
    activity,
    claudeUntil: limits.claudeUntil,
    now,
    force: false
  });
  if (plan.any)
    return null;
  return { ...cached, ttl: plan.ttls };
};
var report = mode === "--cached" ? await getCachedReport(DAY_MS) ?? await getCachedReport(DAY_MS, { allowPartial: true }) : (force ? null : await recent()) ?? await fetchDetailedReport({ force, activity, now });
try {
  if (report)
    recordReport(report);
} catch (error) {
  console.warn("Couldn't record allowance history:", error instanceof Error ? error.message : error);
}
try {
  const at = Date.now();
  report = withBurns(report, readHistory(undefined, at - 2 * BURN_KEEP_MS), at);
} catch (error) {
  console.warn("Couldn't read recent allowance readings:", error instanceof Error ? error.message : error);
}
if (text2) {
  const now = Date.now();
  let charts = [];
  try {
    charts = labelAccounts(reportedCharts(readBurndowns(undefined, now), report), accountNames(report));
  } catch (error) {
    console.warn("Couldn't read allowance history:", error instanceof Error ? error.message : error);
  }
  console.log(textReport({
    report,
    burndowns: charts,
    now,
    width: Number(flagValue("width") ?? NaN),
    graph: !process.argv.includes("--no-graph"),
    provider: flagValue("provider")
  }));
  process.exit(0);
}
var parts = report ? summaryParts(report) : [];
console.log(JSON.stringify({
  report,
  summary: formatSummary(parts),
  parts
}));
