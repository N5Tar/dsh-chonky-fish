// agy can return this diagnostic as the entire answer with stopReason=end_turn.
// Match only the standalone CLI warning, never a model name or a quoted example.
export function isAgyModelWarning(text) {
  return /^⚠️?\s+failed to construct executor: unknown model key MODEL_PLACEHOLDER_[A-Z0-9_]+: model not found$/.test(text.trim())
}
