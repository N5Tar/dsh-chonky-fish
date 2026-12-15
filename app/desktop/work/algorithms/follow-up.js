import { decodeDraft } from './composer.js'

// Commands need a new prompt. A pasted absolute path such as /Users/me/file
// is ordinary text and can still steer the active turn.
export function requiresNewTurn(text) {
  return /^\/[a-z][\w-]*(?:\s|$)/i.test(decodeDraft(text).text.trimStart())
}
