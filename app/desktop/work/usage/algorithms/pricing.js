// Adapted from T3 Code bc0f04d (MIT), see app/desktop/ui/work/T3-LICENSE.txt.
export function createOverrideRateTable(overrides) {
  return new Map(
    Object.entries(overrides).map(([model, prices]) => {
      const cacheCreationCostPerToken = (prices.cacheWriteCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1e6;
      return [
        model.trim(),
        {
          inputCostPerToken: prices.inputCostPerMillionTokens / 1e6,
          outputCostPerToken: prices.outputCostPerMillionTokens / 1e6,
          cacheReadCostPerToken: (prices.cacheReadCostPerMillionTokens ?? prices.inputCostPerMillionTokens) / 1e6,
          cacheCreationCostPerToken,
          cacheCreation1hCostPerToken: cacheCreationCostPerToken,
          fast: null,
          ultrafast: null,
          contextTiers: []
        }
      ];
    })
  );
}
function finiteNumber(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
function readTokenRates(entry, suffix, standard, outputFallback) {
  const input = finiteNumber(entry[`input_cost_per_token${suffix}`]);
  const output = finiteNumber(entry[`output_cost_per_token${suffix}`]) ?? outputFallback ?? null;
  if (input === null || output === null) return null;
  const cacheRate = (name, field, fallback = input) => finiteNumber(entry[`${name}${suffix}`]) ?? (standard !== void 0 && standard.inputCostPerToken > 0 ? standard[field] / standard.inputCostPerToken * input : fallback);
  const cacheCreationCostPerToken = cacheRate(
    "cache_creation_input_token_cost",
    "cacheCreationCostPerToken"
  );
  return {
    inputCostPerToken: input,
    outputCostPerToken: output,
    cacheReadCostPerToken: cacheRate("cache_read_input_token_cost", "cacheReadCostPerToken"),
    cacheCreationCostPerToken,
    cacheCreation1hCostPerToken: cacheRate(
      "cache_creation_input_token_cost_above_1hr",
      "cacheCreation1hCostPerToken",
      cacheCreationCostPerToken
    )
  };
}
function scaleTokenRates(rates, multiple) {
  return {
    inputCostPerToken: rates.inputCostPerToken * multiple,
    outputCostPerToken: rates.outputCostPerToken * multiple,
    cacheReadCostPerToken: rates.cacheReadCostPerToken * multiple,
    cacheCreationCostPerToken: rates.cacheCreationCostPerToken * multiple,
    cacheCreation1hCostPerToken: rates.cacheCreation1hCostPerToken * multiple
  };
}
function fastMultiplier(entry) {
  const specific = entry["provider_specific_entry"];
  if (typeof specific !== "object" || specific === null) return null;
  const fast = finiteNumber(specific["fast"]);
  return fast !== null && fast > 0 ? fast : null;
}
function readSpeedRates(entry, standard, suffix = "") {
  const multiple = fastMultiplier(entry);
  return {
    ...standard,
    fast: multiple === null ? readTokenRates(entry, `${suffix}_priority`, standard) : scaleTokenRates(standard, multiple),
    ultrafast: readTokenRates(entry, `${suffix}_ultrafast`, standard)
  };
}
const CONTEXT_TIER_INPUT_KEY = /^input_cost_per_token_above_(\d{1,7})k_tokens(?:_priority|_ultrafast)?$/;
function readContextTiers(entry, base) {
  const thresholds = new Set();
  for (const key of Object.keys(entry)) {
    const match = CONTEXT_TIER_INPUT_KEY.exec(key);
    if (match !== null) thresholds.add(match[1]);
  }
  return [...thresholds].map((threshold) => {
    const suffix = `_above_${threshold}k_tokens`;
    const standard = readTokenRates(entry, suffix, base, base.outputCostPerToken) ?? base;
    return {
      thresholdTokens: Number(threshold) * 1e3,
      rate: readSpeedRates(entry, standard, suffix)
    };
  }).toSorted((a, b) => b.thresholdTokens - a.thresholdTokens);
}
const FIRST_PARTY_PROVIDERS = new Set([
  "anthropic",
  "deepseek",
  "gemini",
  "meta",
  "mistral",
  "openai",
  "xai"
]);
export function parseRateTable(document) {
  const table = new Map();
  if (typeof document !== "object" || document === null) return table;
  for (const [name, raw] of Object.entries(document)) {
    if (typeof raw !== "object" || raw === null) continue;
    const entry = raw;
    const standard = readTokenRates(entry, "");
    if (standard === null) continue;
    const key = normalizeRateKey(name);
    if (key.length === 0) continue;
    table.set(key, {
      ...readSpeedRates(entry, standard),
      contextTiers: readContextTiers(entry, standard)
    });
  }
  const aliasCandidates = new Map();
  for (const [key, rate] of table) {
    const slash = key.indexOf("/");
    const alias = slash === -1 ? bedrockBaseModelName(key) : bareModelName(key);
    if (alias.length === 0 || alias === key || table.has(alias)) continue;
    const firstParty = slash !== -1 && FIRST_PARTY_PROVIDERS.has(key.slice(0, slash));
    const held = aliasCandidates.get(alias);
    if (held === void 0 || firstParty && !held.firstParty) {
      aliasCandidates.set(alias, { rate, firstParty });
    } else if (held.rate !== null && firstParty === held.firstParty) {
      aliasCandidates.set(alias, { rate: mergeAliasRate(held.rate, rate), firstParty });
    }
  }
  for (const [alias, { rate }] of aliasCandidates) {
    if (rate !== null) table.set(alias, rate);
  }
  return table;
}
function sameTokenRates(a, b) {
  if (a === null || b === null) return a === b;
  return a.inputCostPerToken === b.inputCostPerToken && a.outputCostPerToken === b.outputCostPerToken && a.cacheReadCostPerToken === b.cacheReadCostPerToken && a.cacheCreationCostPerToken === b.cacheCreationCostPerToken && a.cacheCreation1hCostPerToken === b.cacheCreation1hCostPerToken;
}
function mergeSpeedRates(a, b) {
  const fast = a.fast ?? b.fast;
  const ultrafast = a.ultrafast ?? b.ultrafast;
  if (!sameTokenRates(a, b) || !sameTokenRates(fast, b.fast ?? fast) || !sameTokenRates(ultrafast, b.ultrafast ?? ultrafast)) {
    return null;
  }
  return { ...a, fast, ultrafast };
}
function mergeContextTiers(a, b) {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  if (a.length !== b.length) return null;
  const merged = [];
  for (const [index, tier] of a.entries()) {
    const other = b[index];
    const rate = mergeSpeedRates(tier.rate, other.rate);
    if (tier.thresholdTokens !== other.thresholdTokens || rate === null) return null;
    merged.push({ thresholdTokens: tier.thresholdTokens, rate });
  }
  return merged;
}
function mergeAliasRate(a, b) {
  const speeds = mergeSpeedRates(a, b);
  const contextTiers = mergeContextTiers(a.contextTiers, b.contextTiers);
  return speeds === null || contextTiers === null ? null : { ...speeds, contextTiers };
}
function promptTokens(totals) {
  return totals.uncachedInputTokens + totals.cachedInputTokens + totals.cacheCreationTokens;
}
function ratesAt(rate, speed, totals) {
  const prompt = promptTokens(totals);
  const tier = rate.contextTiers.find((tier2) => prompt > tier2.thresholdTokens)?.rate;
  if (speed === "standard") return tier ?? rate;
  return tier?.[speed] ?? rate[speed] ?? tier ?? rate;
}
function normalizeRateKey(model) {
  return model.trim().toLowerCase();
}
function bareModelName(key) {
  const slash = key.lastIndexOf("/");
  return slash === -1 ? key : key.slice(slash + 1);
}
function bedrockBaseModelName(key) {
  return key.startsWith("anthropic.") ? key.slice("anthropic.".length) : key;
}
function stripVariantSuffix(key) {
  const bracket = key.indexOf("[");
  return bracket === -1 ? key : key.slice(0, bracket);
}
const UNPRICEABLE_MODELS = new Set([
  "<synthetic>",
  "synthetic",
  "opus",
  "sonnet",
  "haiku",
  "fable"
]);
const resolvedRates = new WeakMap();
export function lookupRate(table, model) {
  let resolved = resolvedRates.get(table);
  if (resolved === void 0) {
    resolved = new Map();
    resolvedRates.set(table, resolved);
  }
  let rate = resolved.get(model);
  if (rate === void 0) {
    rate = resolveRate(table, model);
    resolved.set(model, rate);
  }
  return rate;
}
export function isUnlistedModel(table, model) {
  const bareName = bareModelName(stripVariantSuffix(normalizeRateKey(model)));
  return bareName.length > 0 && !UNPRICEABLE_MODELS.has(bareName) && lookupRate(table, model) === null;
}
function resolveRate(table, model) {
  const key = stripVariantSuffix(normalizeRateKey(model));
  const bareName = bareModelName(key);
  if (bareName.length === 0 || UNPRICEABLE_MODELS.has(bareName)) return null;
  return table.get(key) ?? null;
}
function recordRate(table, record) {
  const rate = record.rateModel === void 0 ? null : lookupRate(table, record.rateModel);
  return rate ?? lookupRate(table, record.model);
}
function costByCategory(record, rates) {
  const { totals } = record;
  const oneHour = Math.min(record.cacheCreation1hTokens ?? 0, totals.cacheCreationTokens);
  return {
    input: totals.uncachedInputTokens * rates.inputCostPerToken,
    cacheRead: totals.cachedInputTokens * rates.cacheReadCostPerToken,
    cacheWrite: (totals.cacheCreationTokens - oneHour) * rates.cacheCreationCostPerToken + oneHour * rates.cacheCreation1hCostPerToken,
    output: totals.outputTokens * rates.outputCostPerToken
  };
}
function sumCategories(cost) {
  return cost.input + cost.cacheRead + cost.cacheWrite + cost.output;
}
export function priceUsage(table, record, overrides) {
  const { model, totals, reportedCostUsd } = record;
  const override = overrides?.get(model.trim());
  const reported = override === void 0 && reportedCostUsd !== null && Number.isFinite(reportedCostUsd) ? reportedCostUsd : null;
  const unsplit = (costUsd, costSource) => ({
    costUsd,
    costSource,
    categoryCostUsd: null,
    speedPremiumUsd: 0
  });
  const rate = override ?? recordRate(table, record);
  if (rate === null) {
    return reported === null ? unsplit(0, "unpriced") : unsplit(reported, "providerReported");
  }
  const listCost = costByCategory(record, ratesAt(rate, record.speed, totals));
  const listCostUsd = sumCategories(listCost);
  if (reported !== null && listCostUsd <= 0) return unsplit(reported, "providerReported");
  const premiumUsd = record.speed === "standard" ? 0 : listCostUsd - sumCategories(costByCategory(record, ratesAt(rate, "standard", totals)));
  const scale = reported === null ? 1 : reported / listCostUsd;
  return {
    costUsd: reported ?? listCostUsd,
    costSource: reported === null ? "modelPriced" : "providerReported",
    categoryCostUsd: {
      input: listCost.input * scale,
      cacheRead: listCost.cacheRead * scale,
      cacheWrite: listCost.cacheWrite * scale,
      output: listCost.output * scale
    },
    speedPremiumUsd: premiumUsd * scale
  };
}
export function cacheSavingsUsd(table, record, overrides) {
  const rate = overrides?.get(record.model.trim()) ?? recordRate(table, record);
  if (rate === null) return 0;
  const rates = ratesAt(rate, record.speed, record.totals);
  return record.totals.cachedInputTokens * (rates.inputCostPerToken - rates.cacheReadCostPerToken);
}
