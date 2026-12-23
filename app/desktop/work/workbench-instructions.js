import { readFileSync } from 'node:fs'

let cached

export function workbenchInstructions() {
  if (cached !== undefined) return cached
  try {
    cached = readFileSync(new URL('./AGENTS.md', import.meta.url), 'utf8').trim()
  } catch {
    cached = ''
  }
  return cached
}
