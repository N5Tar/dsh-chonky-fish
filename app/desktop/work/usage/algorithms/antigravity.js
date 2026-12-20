// Adapted from T3 Code bc0f04d (MIT), see app/desktop/ui/work/T3-LICENSE.txt.
function fields(bytes) {
  let offset = 0;
  const result = new Map();
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; shift < 70n; shift += 7n) {
      const byte = bytes[offset++];
      if (byte === void 0 || shift === 63n && byte > 1) {
        throw new Error("Invalid Antigravity protobuf varint");
      }
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) {
        return value > BigInt(Number.MAX_SAFE_INTEGER) ? value : Number(value);
      }
    }
    throw new Error("Invalid Antigravity protobuf varint");
  };
  while (offset < bytes.length) {
    const tag = varint();
    if (typeof tag !== "number") throw new Error("Invalid protobuf field");
    const number = Math.floor(tag / 8);
    const wire = tag % 8;
    if (number === 0) throw new Error("Invalid protobuf field");
    let value;
    if (wire === 0) {
      value = varint();
    } else if (wire === 1 || wire === 5 || wire === 2) {
      const length = wire === 2 ? varint() : wire === 1 ? 8 : 4;
      if (typeof length !== "number") throw new Error("Invalid protobuf field length");
      if (length > bytes.length - offset) throw new Error("Truncated protobuf field");
      value = bytes.subarray(offset, offset + length);
      offset += length;
      if (wire !== 2) continue;
    } else {
      throw new Error("Unsupported protobuf wire type");
    }
    const entries = result.get(number) ?? [];
    entries.push(value);
    result.set(number, entries);
  }
  return result;
}
const numberAt = (value, key) => {
  const entry = value.get(key)?.[0];
  return typeof entry === "number" ? entry : 0;
};
const bytesAt = (value, key) => {
  const entry = value.get(key)?.[0];
  return entry instanceof Uint8Array ? entry : void 0;
};
const nested = (value, key) => {
  const bytes = bytesAt(value, key);
  return bytes === void 0 ? new Map() : fields(bytes);
};
const textAt = (value, key) => {
  const bytes = bytesAt(value, key);
  return bytes === void 0 ? "" : new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
};
const timestamp = (value) => {
  const seconds = numberAt(value, 1);
  return seconds > 0 ? seconds * 1e3 + Math.floor(numberAt(value, 2) / 1e6) : null;
};
const MODEL_IDS = {
  246: "gemini-2.5-pro",
  312: "gemini-2.5-flash",
  313: "gemini-2.5-flash-thinking",
  329: "gemini-2.5-flash-thinking",
  330: "gemini-2.5-flash-lite",
  281: "claude-sonnet-4",
  282: "claude-sonnet-4",
  290: "claude-opus-4",
  291: "claude-opus-4",
  333: "claude-sonnet-4-5",
  334: "claude-sonnet-4-5",
  340: "claude-haiku-4-5",
  341: "claude-haiku-4-5",
  342: "gpt-oss-120b-medium",
  1026: "claude-opus-4-6",
  1035: "claude-sonnet-4-6",
  1016: "gemini-3.1-pro",
  1036: "gemini-3.1-pro",
  1037: "gemini-3.1-pro",
  1018: "gemini-3-flash-preview",
  1084: "gemini-3-flash-preview",
  1047: "gemini-3-flash-preview",
  1020: "gemini-3.5-flash-medium",
  1021: "gemini-3.1-flash-image",
  1050: "gemini-3.1-flash-lite",
  1071: "gemini-3.6-flash-high",
  1072: "gemini-3.6-flash-medium",
  1073: "gemini-3.6-flash-low",
  1132: "gemini-3.5-flash-high",
  1133: "gemini-3.5-flash-high",
  1187: "gemini-3.5-flash-extra-low",
  1196: "gemini-3.6-flash",
  1266: "gemini-3.6-flash",
  1298: "gemini-3.7-flash-high",
  1299: "gemini-3.7-flash-medium",
  1300: "gemini-3.7-flash-low",
  1301: "gemini-3.7-flash-tiered",
  1318: "gemini-3.8-flash-high",
  1319: "gemini-3.8-flash-medium",
  1320: "gemini-3.8-flash-low",
  1322: "gemini-3.8-flash-tiered",
  1402: "claude-opus-5-5",
  1417: "gemini-4-argon",
  1418: "gemini-4-argon",
  1419: "gemini-4-argon",
  1427: "gemini-4-carbon",
  1437: "gemini-4-carbon",
  1525: "gemini-4-hydrogen",
  1526: "gemini-4-hydrogen",
  1527: "gemini-4-hydrogen",
  1532: "gemini-4-neon",
  1533: "gemini-4-neon",
  1537: "gemini-pro-orchestrator-neon",
  1667: "gemini-pro-orchestrator",
  1669: "gemini-4-hydrogen-orchestrator"
};
export const antigravityRateModel = (model) => {
  const base = model.replace(
    /-(?:extra-low|low|medium|high|tiered|control|thinking|agent|orchestrator|trial|n|r)$/,
    ""
  );
  return /^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model) ? "gemini-3.5-flash" : model === "gemini-3.7-flash-safety-le" ? "gemini-3.7-flash" : model === "gemini-pro-orchestrator-neon" ? "gemini-4-neon" : model === "gemini-pro-orchestrator-g1-pro" ? "gemini-4-argon" : model === "gemini-pro-orchestrator" ? "gemini-4-carbon" : base === "gemini-3-flash" ? "gemini-3-flash-preview" : base;
};
function withRateModel(record) {
  const rateModel = antigravityRateModel(record.model);
  return rateModel === record.model ? record : { ...record, rateModel };
}
function modelName(name) {
  if (name) {
    const normalized = name.toLowerCase().replace(/\s*\(([^)]*)\)\s*$/, "-$1").replace(/\s+/g, "-");
    if (normalized.startsWith("claude-")) {
      return normalized.replace(/^claude-(\d+(?:\.\d+)?)-(sonnet|opus|haiku)/, "claude-$2-$1").replaceAll(".", "-");
    }
    return normalized;
  }
  return "";
}
function isConcreteModel(model) {
  return /^(?:gemini-\d|claude-(?:sonnet|opus|haiku)-\d|gpt-)/.test(model) && !/^gemini-3-flash-(?:agent(?:-[ab])?|[ab])$/.test(model);
}
function rememberModel(models, id, model) {
  const previous = models.get(id);
  if (previous === void 0) models.set(id, model);
  else if (previous !== model && (previous === null || model === null || antigravityRateModel(previous) !== antigravityRateModel(model)))
    models.set(id, null);
}
function metadata(bytes, step) {
  const root = fields(bytes);
  if (!step && bytesAt(root, 1) === void 0) {
    throw new Error("Missing Antigravity generation metadata");
  }
  const data = step ? root : nested(root, 1);
  const model = step ? nested(data, 24) : data;
  const usage = bytesAt(data, step ? 9 : 4);
  const primaryUsage = usage === void 0 ? void 0 : fields(usage.slice());
  const usages = primaryUsage === void 0 ? [] : [primaryUsage];
  for (const retry of data.get(step ? 28 : 17) ?? []) {
    if (!(retry instanceof Uint8Array)) throw new Error("Invalid retry metadata");
    const retryUsage = bytesAt(fields(retry), 2);
    if (retryUsage !== void 0) usages.push(fields(retryUsage.slice()));
  }
  const names = [textAt(model, step ? 12 : 19), textAt(model, step ? 8 : 21)].map(modelName);
  return {
    model: names.find(isConcreteModel) ?? names.find((name) => name && !/^model[_-]/.test(name)) ?? "",
    modelId: numberAt(model, step ? 1 : 3) || (primaryUsage === void 0 ? 0 : numberAt(primaryUsage, 1)),
    timestampMs: step ? timestamp(nested(data, 8)) ?? timestamp(nested(data, 1)) : timestamp(nested(nested(data, 9), 4)),
    usages
  };
}
function blob(value) {
  if (!(value instanceof Uint8Array)) throw new Error("Invalid Antigravity metadata blob");
  return value;
}
function usageCandidates(sessionId, generations, steps, trajectoryTimestamp, fallbackTimestamp) {
  const records = [];
  const generationModels = new Map(generations.map(({ idx, entry }) => [idx, entry]));
  for (const [source, entries] of [
    ["step", steps],
    ["generation", generations]
  ]) {
    for (const [index, { idx, entry }] of entries.entries()) {
      for (const [usageIndex, usage] of entry.usages.entries()) {
        const modelId = numberAt(usage, 1) || entry.modelId;
        const generation = source === "step" ? generationModels.get(idx) : void 0;
        const matches = (metadata2) => modelId === 0 || metadata2.modelId === modelId;
        const model = matches(entry) && entry.model ? entry.model : generation && matches(generation) ? generation.model : "";
        const outputTokens = Math.max(numberAt(usage, 3), numberAt(usage, 9) + numberAt(usage, 10));
        const totals = {
          uncachedInputTokens: numberAt(usage, 2),
          cachedInputTokens: numberAt(usage, 5),
          cacheCreationTokens: numberAt(usage, 4),
          outputTokens,
          reasoningTokens: Math.min(outputTokens, numberAt(usage, 9))
        };
        if (totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens + outputTokens === 0)
          continue;
        const keys = [11, 12, 7].flatMap((key) => {
          const id = textAt(usage, key);
          return id ? [`antigravity:${key}:${id}`] : [];
        });
        const record = {
          provider: "antigravity",
          sessionId,
          timestampMs: entry.timestampMs ?? trajectoryTimestamp ?? fallbackTimestamp,
          model,
          totals,
          reportedCostUsd: null,
          speed: "standard",
          dedupeKey: keys[0] ?? `antigravity:${sessionId}:${source}:${index}:${usageIndex}`
        };
        records.push({
          record,
          modelId,
          modelQuality: isConcreteModel(model) ? 4 : model ? 1 : 0,
          keys,
          timestampQuality: entry.timestampMs !== null ? 2 : trajectoryTimestamp !== null ? 1 : 0
        });
      }
    }
  }
  return records;
}
export function readMetadata(db, sessionId, fallbackTimestamp) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map((r) => r.name));
  const rows = (table, query) => tables.has(table) ? db.prepare(query).iterate() : [];
  const get = (table, query, step) => Array.from(rows(table, query), ({ idx, data }) => ({ idx, entry: metadata(blob(data), step) }));
  const generations = get("gen_metadata", "SELECT idx,data FROM gen_metadata ORDER BY idx", false);
  const steps = get("steps", "SELECT idx,metadata AS data FROM steps ORDER BY idx", true);
  let time = null;
  for (const row of rows("trajectory_metadata_blob", "SELECT data FROM trajectory_metadata_blob")) time ??= timestamp(nested(fields(blob(row.data)), 2));
  const models = new Map();
  for (const { entry } of [...generations, ...steps]) if (entry.modelId > 0 && isConcreteModel(entry.model)) rememberModel(models, entry.modelId, entry.model);
  return { models, candidates: usageCandidates(sessionId, generations, steps, time, fallbackTimestamp) };
}
export function combineDatabases(databases) {
  const models = new Map();
  for (const data of databases) for (const [id, model] of data.models) rememberModel(models, id, model);
  const identities = new Map();
  const groups = [];
  const find = (index) => {
    let root = index;
    while (groups[root].parent !== root) root = groups[root].parent;
    while (index !== root) {
      const parent = groups[index].parent;
      groups[index].parent = root;
      index = parent;
    }
    return root;
  };
  const merge = (left, right) => {
    let a = find(left);
    let b = find(right);
    if (a === b) return a;
    if (groups[a].size < groups[b].size) [a, b] = [b, a];
    const target = groups[a];
    const source = groups[b];
    const first = target.owner < source.owner ? target : source;
    const bestModel = source.modelQuality === target.modelQuality ? first : source.modelQuality > target.modelQuality ? source : target;
    const bestTime = source.timestampQuality > target.timestampQuality || source.timestampQuality === target.timestampQuality && source.record.timestampMs < target.record.timestampMs ? source : target;
    const x = target.record.totals;
    const y = source.record.totals;
    target.record = {
      ...first.record,
      model: bestModel.record.model,
      timestampMs: bestTime.record.timestampMs,
      totals: {
        uncachedInputTokens: Math.max(x.uncachedInputTokens, y.uncachedInputTokens),
        cachedInputTokens: Math.max(x.cachedInputTokens, y.cachedInputTokens),
        cacheCreationTokens: Math.max(x.cacheCreationTokens, y.cacheCreationTokens),
        outputTokens: Math.max(x.outputTokens, y.outputTokens),
        reasoningTokens: Math.max(x.reasoningTokens, y.reasoningTokens)
      }
    };
    target.timestampQuality = bestTime.timestampQuality;
    target.modelQuality = bestModel.modelQuality;
    target.owner = first.owner;
    target.fileIndex = first.fileIndex;
    target.size += source.size;
    source.parent = a;
    return a;
  };
  const append = (candidate, fileIndex) => {
    const index = groups.length;
    groups.push({ ...candidate, parent: index, size: 1, owner: index, fileIndex });
    for (const key of candidate.keys) {
      const existing = identities.get(key);
      if (existing !== void 0) merge(index, existing);
      identities.set(key, index);
    }
  };
  for (const [fileIndex, data] of databases.entries()) {
    for (const [index, candidate] of data.candidates.entries()) {
      const learned = models.get(candidate.modelId);
      const fallback = learned === null ? void 0 : MODEL_IDS[candidate.modelId];
      const model = (candidate.modelQuality === 4 ? candidate.record.model : "") || learned || fallback || candidate.record.model || (candidate.modelId > 0 ? `antigravity-model-${candidate.modelId}` : "antigravity-unknown");
      append(
        {
          ...candidate,
          record: { ...candidate.record, model },
          modelQuality: candidate.modelQuality === 4 ? 4 : learned ? 3 : fallback ? 2 : candidate.modelQuality
        },
        fileIndex
      );
    }
  }
  return groups.flatMap((group, i) => group.parent === i ? [withRateModel(group.record)] : []);
}
