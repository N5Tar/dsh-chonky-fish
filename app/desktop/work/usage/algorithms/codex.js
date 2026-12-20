// Adapted from T3 Code bc0f04d (MIT), see app/desktop/ui/work/T3-LICENSE.txt.
const parseTimestampMs = (value) => {
  const n = Date.parse(value);
  return Number.isFinite(n) ? n : null;
};
const CODEX_USAGE_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens", "total_tokens"];
const isCodexTokenUsage = (u) => CODEX_USAGE_FIELDS.every((k) => Number.isSafeInteger(u[k]) && u[k] >= 0) && u.cached_input_tokens + u.cache_write_input_tokens <= u.input_tokens && u.reasoning_output_tokens <= u.output_tokens && u.total_tokens >= u.input_tokens + u.output_tokens;
function readCodexTokenUsage(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value;
  const input = raw["input_tokens"];
  const output = raw["output_tokens"];
  if (typeof input !== "number" || typeof output !== "number") return null;
  const usage = {
    input_tokens: input,
    cached_input_tokens: raw["cached_input_tokens"] === void 0 ? 0 : raw["cached_input_tokens"],
    cache_write_input_tokens: raw["cache_write_input_tokens"] === void 0 ? 0 : raw["cache_write_input_tokens"],
    output_tokens: output,
    reasoning_output_tokens: raw["reasoning_output_tokens"] === void 0 ? 0 : raw["reasoning_output_tokens"],
    total_tokens: raw["total_tokens"] === void 0 ? input + output : raw["total_tokens"]
  };
  return isCodexTokenUsage(usage) ? usage : null;
}
function dateCodexBaseline(state, timestampMs) {
  state.latestCumulativeAtMs = Math.max(state.latestCumulativeAtMs ?? timestampMs, timestampMs);
}
function rebaseCodexUsage(state, cumulative, timestampMs) {
  state.lastCumulativeUsage = cumulative;
  dateCodexBaseline(state, timestampMs);
  delete state.unreportedRequests;
  if (cumulative.input_tokens + cumulative.output_tokens === 0) delete state.sequenceStartSignature;
}
function advanceCodexUsage(previous, last) {
  return readCodexTokenUsage(
    Object.fromEntries(CODEX_USAGE_FIELDS.map((key) => [key, (previous?.[key] ?? 0) + last[key]]))
  );
}
function unreportedRequests(previous, cumulative, last, pending) {
  if (previous === null || pending === void 0 || CODEX_USAGE_FIELDS.some(
    (key) => cumulative[key] - previous[key] !== pending.reduce((sum, request) => sum + request.usage[key], 0)
  )) {
    return null;
  }
  const final = pending.at(-1);
  const remainder = readCodexTokenUsage(
    Object.fromEntries(CODEX_USAGE_FIELDS.map((key) => [key, final.usage[key] - last[key]]))
  );
  if (remainder === null) return null;
  return [...pending.slice(0, -1), { ...final, usage: remainder }].filter(
    (request) => request.usage.input_tokens + request.usage.output_tokens > 0
  );
}
function discardedRequests(pending, last) {
  const final = pending?.at(-1);
  if (pending === void 0 || final === void 0) return 0;
  const reported = CODEX_USAGE_FIELDS.every((key) => final.usage[key] === last[key]);
  return pending.length - (reported ? 1 : 0);
}
export function initialCodexScanState() {
  return {
    model: "",
    speed: "standard",
    sessionId: "",
    lastUsageSignature: null,
    lastCumulativeUsage: null,
    malformedRecords: 0,
    sawSessionMeta: false,
    modelProvider: "",
    turnId: "",
    sawThreadSettings: false,
    suppressingForkCopies: false,
    forkCopyAnchorMs: 0
  };
}
const FORK_COPY_MAX_GAP_MS = 1e3;
function isForkedSessionMeta(payload) {
  if (typeof payload["forked_from_id"] === "string") return true;
  const source = payload["source"];
  if (typeof source !== "object" || source === null) return false;
  const subagent = source["subagent"];
  if (typeof subagent !== "object" || subagent === null) return false;
  const spawn = subagent["thread_spawn"];
  if (typeof spawn !== "object" || spawn === null) return false;
  return typeof spawn["parent_thread_id"] === "string";
}
function isForkCopy(state, timestampMs) {
  if (!state.suppressingForkCopies) return false;
  if (timestampMs - state.forkCopyAnchorMs < FORK_COPY_MAX_GAP_MS) {
    state.forkCopyAnchorMs = timestampMs;
    return true;
  }
  state.suppressingForkCopies = false;
  state.lastUsageSignature = null;
  return false;
}
export function parseCodexLine(line, state) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  return parseCodexRecord(parsed, state);
}
function parseCodexRecord(parsed, state) {
  if (typeof parsed !== "object" || parsed === null) return [];
  const record = parsed;
  const payload = record["payload"];
  if (typeof payload !== "object" || payload === null) return [];
  const payloadRecord = payload;
  const payloadType = payloadRecord["type"];
  if (record["type"] === "session_meta") {
    if (state.sawSessionMeta) return [];
    state.sawSessionMeta = true;
    const id = payloadRecord["id"] ?? payloadRecord["session_id"];
    if (typeof id === "string") state.sessionId = id;
    if (typeof payloadRecord["model_provider"] === "string") {
      state.modelProvider = payloadRecord["model_provider"];
    }
    const metaTimestampMs = parseTimestampMs(record["timestamp"]);
    if (metaTimestampMs !== null && isForkedSessionMeta(payloadRecord)) {
      state.suppressingForkCopies = true;
      state.forkCopyAnchorMs = metaTimestampMs;
    }
    return [];
  }
  if (record["type"] === "turn_context") {
    state.requestLedgerActive = false;
    if (typeof payloadRecord["model"] === "string") state.model = payloadRecord["model"];
    state.turnId = typeof payloadRecord["turn_id"] === "string" && typeof payloadRecord["model"] === "string" && payloadRecord["model"].length > 0 ? payloadRecord["turn_id"] : "";
    return [];
  }
  if (record["type"] === "token_usage_record") {
    const timestampMs2 = parseTimestampMs(record["timestamp"]);
    const usage = readCodexTokenUsage(payloadRecord["usage"]);
    if (timestampMs2 === null || usage === null || state.model.length === 0) return [];
    if (isForkCopy(state, timestampMs2)) return [];
    const responseId = payloadRecord["response_id"];
    if (typeof responseId === "string" && responseId.length > 0) {
      const pending2 = state.unreportedRequests ?? [];
      state.requestLedgerActive = true;
      for (const request of pending2) {
        state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, request.usage);
      }
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, usage);
      dateCodexBaseline(state, timestampMs2);
      delete state.unreportedRequests;
      return [
        ...pending2.map((request) => codexRequestRecord(state, request.usage, request)),
        {
          ...codexRequestRecord(state, usage, codexAttribution(state, timestampMs2)),
          dedupeKey: JSON.stringify(["codex", state.sessionId, responseId])
        }
      ];
    }
    state.requestLedgerActive = false;
    (state.unreportedRequests ??= []).push({ ...codexAttribution(state, timestampMs2), usage });
    return [];
  }
  if (payloadType === "thread_settings_applied") {
    state.sawThreadSettings = true;
    const settings = payloadRecord["thread_settings"];
    if (typeof settings === "object" && settings !== null) {
      state.speed = codexSpeed(settings["service_tier"]);
    }
    return [];
  }
  if (payloadType !== "token_count") return [];
  const info = payloadRecord["info"];
  if (typeof info !== "object" || info === null) return [];
  const infoRecord = info;
  const timestampMs = parseTimestampMs(record["timestamp"]);
  if (timestampMs === null || state.model.length === 0) return [];
  const last = readCodexTokenUsage(infoRecord["last_token_usage"]);
  const rawCumulative = infoRecord["total_token_usage"];
  const hasCumulative = rawCumulative !== void 0 && rawCumulative !== null;
  const cumulative = hasCumulative ? readCodexTokenUsage(rawCumulative) : null;
  if (isForkCopy(state, timestampMs)) {
    const signature2 = last === null ? null : JSON.stringify(last);
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    else if (!hasCumulative && last !== null && signature2 !== state.lastUsageSignature) {
      state.lastCumulativeUsage = advanceCodexUsage(state.lastCumulativeUsage, last);
      dateCodexBaseline(state, timestampMs);
    }
    state.lastUsageSignature = signature2;
    return [];
  }
  if (state.requestLedgerActive) {
    if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
    return [];
  }
  const previous = state.lastCumulativeUsage;
  const latestCumulativeAtMs = state.latestCumulativeAtMs;
  const pending = state.unreportedRequests;
  if (cumulative !== null) rebaseCodexUsage(state, cumulative, timestampMs);
  if (last === null || hasCumulative && cumulative === null) {
    noteMalformedRecord(state, timestampMs);
    return [];
  }
  if (last.input_tokens + last.output_tokens === 0) {
    state.lastUsageSignature = null;
    return [];
  }
  if (cumulative !== null && previous !== null && CODEX_USAGE_FIELDS.every((key) => cumulative[key] === previous[key])) {
    return [];
  }
  if (last.total_tokens !== last.input_tokens + last.output_tokens) {
    noteMalformedRecord(state, timestampMs);
    return [];
  }
  const signature = JSON.stringify(last);
  let unreported = [];
  if (cumulative !== null) {
    const restarted = CODEX_USAGE_FIELDS.every((key) => cumulative[key] === last[key]);
    const sequenceStart = JSON.stringify([timestampMs, last]);
    if (restarted && sequenceStart === state.sequenceStartSignature) {
      state.lastCumulativeUsage = previous;
      if (latestCumulativeAtMs === void 0) delete state.latestCumulativeAtMs;
      return [];
    }
    const lowered = previous !== null && CODEX_USAGE_FIELDS.some((key) => cumulative[key] < previous[key]);
    const rewound = lowered && latestCumulativeAtMs !== void 0 && timestampMs > latestCumulativeAtMs;
    const reconciled = previous === null || rewound ? readCodexTokenUsage(
      Object.fromEntries(CODEX_USAGE_FIELDS.map((key) => [key, cumulative[key] - last[key]]))
    ) !== null : CODEX_USAGE_FIELDS.every((key) => cumulative[key] - previous[key] === last[key]);
    if (!restarted && !reconciled) {
      const bridged = unreportedRequests(previous, cumulative, last, pending);
      if (bridged === null) {
        const replayed = latestCumulativeAtMs !== void 0 && (timestampMs < latestCumulativeAtMs || timestampMs === latestCumulativeAtMs && lowered && cumulative.input_tokens + cumulative.output_tokens > 0);
        if (replayed) {
          state.lastCumulativeUsage = previous;
          if (pending !== void 0) state.unreportedRequests = pending;
        }
        noteMalformedRecord(state, timestampMs);
        return [];
      }
      unreported = bridged;
    } else if (!restarted && rewound) {
      noteMalformedRecord(state, timestampMs, discardedRequests(pending, last));
    }
    if (restarted) state.sequenceStartSignature = sequenceStart;
  } else {
    if (signature === state.lastUsageSignature) return [];
    const advanced = advanceCodexUsage(previous, last);
    if (advanced === null) {
      noteMalformedRecord(state, timestampMs);
      return [];
    }
    state.lastCumulativeUsage = advanced;
    dateCodexBaseline(state, timestampMs);
  }
  state.lastUsageSignature = signature;
  return [
    ...unreported.map((request) => codexRequestRecord(state, request.usage, request)),
    codexRequestRecord(state, last, codexAttribution(state, timestampMs))
  ];
}
function noteMalformedRecord(state, timestampMs, count = 1) {
  state.malformedRecords += count;
  const timestamps = state.malformedRecordTimestamps ??= [];
  for (let index = 0; index < count; index++) timestamps.push(timestampMs);
}
function codexAttribution(state, timestampMs) {
  return {
    timestampMs,
    model: state.model,
    turnId: state.turnId,
    speed: state.speed,
    sawThreadSettings: state.sawThreadSettings
  };
}
function codexRequestRecord(state, usage, { timestampMs, model, turnId, speed, sawThreadSettings }) {
  const inputTokens = usage.input_tokens;
  const cachedInputTokens = usage.cached_input_tokens;
  const cacheCreationTokens = usage.cache_write_input_tokens;
  const outputTokens = usage.output_tokens;
  const totals = {
    // Codex reports `input_tokens` inclusive of the cached portion.
    uncachedInputTokens: inputTokens - cachedInputTokens - cacheCreationTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    // Reported inside output_tokens, surfaced separately for the token mix.
    reasoningTokens: usage.reasoning_output_tokens
  };
  return {
    provider: "codex",
    timestampMs,
    model,
    sessionId: state.sessionId,
    totals,
    reportedCostUsd: null,
    speed,
    ...!sawThreadSettings && state.modelProvider === "openai" && state.sessionId.length > 0 && turnId.length > 0 ? { unresolvedServiceTierTurnId: turnId } : {},
    dedupeKey: null
  };
}
function codexSpeed(serviceTier) {
  if (serviceTier === "priority" || serviceTier === "fast") return "fast";
  if (serviceTier === "ultrafast") return "ultrafast";
  return "standard";
}
