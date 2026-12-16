// A position maps to exactly one field of the live request. Values from the
// CLI (including duplicate labels) never act as UI identifiers.
export function validAnswers(fields, answers, limit) {
  if (!Array.isArray(answers) || answers.length !== fields.length) return false
  let chars = 0
  return fields.every(({ options, required, type, other, min, max }, i) => {
    const answer = answers[i]
    if (answer === null) return !required
    if (typeof answer === 'string') {
      chars += answer.length
      if (!answer.trim() || chars > limit || answer.includes('\0') || !answer.isWellFormed()) return false
      if (type === 'integer' || type === 'number') {
        const number = Number(answer)
        return Number.isFinite(number) && (type !== 'integer' || Number.isSafeInteger(number))
      }
      return type === 'text' || !!other
    }
    if (!Array.isArray(answer) || !options.length || new Set(answer).size !== answer.length ||
        !answer.every(n => Number.isInteger(n) && n >= 0 && n < options.length)) return false
    return type === 'multi' ? answer.length >= min && answer.length <= max : answer.length === 1
  })
}
