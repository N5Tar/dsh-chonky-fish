import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { DESKTOP } from '../../../../../core/contracts/spec.js'
import {
  createBubbleBatch,
  createRipple,
  isHostPageReady,
  normalizeLocale,
  normalizeSurface,
  readLaunchState,
  resolveWelcomePlan,
  stepPondState,
  welcomeCopy,
} from '../algorithms/choreography.js'
import { buildWelcome } from '../build.mjs'

const spec = DESKTOP.welcome

// 1. State schema parsing & fallback
assert.deepEqual(readLaunchState(null, spec), { schema: spec.schema, completed: false, surface: 'companion' })
assert.deepEqual(readLaunchState({ schema: 999, completed: true, surface: 'work' }, spec), {
  schema: spec.schema,
  completed: false,
  surface: 'companion',
})
assert.deepEqual(readLaunchState({ schema: spec.schema, completed: true, surface: 'work' }, spec), {
  schema: spec.schema,
  completed: true,
  surface: 'work',
})
assert.equal(normalizeSurface('invalid'), 'companion')
assert.equal(normalizeLocale('en-US'), 'en')
assert.equal(normalizeLocale('zh-CN'), 'zh-CN')

// 2. Plan resolution (first launch, loading, handoff, reduced motion, inactive)
assert.deepEqual(resolveWelcomePlan(null, spec), { show: false })
assert.deepEqual(resolveWelcomePlan({ active: false, mode: 'first' }, spec), { show: false })

const firstPlan = resolveWelcomePlan({ active: true, mode: 'first', surface: 'companion', workAvailable: true, locale: 'zh-CN' }, spec)
assert.equal(firstPlan.show, true)
assert.equal(firstPlan.mode, 'first')
assert.equal(firstPlan.workAvailable, true)
assert.equal(firstPlan.timings.act2AtMs, 220)
assert.equal(firstPlan.timings.fadeOutMs, spec.fadeOutMs)

const reducedPlan = resolveWelcomePlan({ active: true, mode: 'loading', surface: 'work', locale: 'en' }, spec, { reducedMotion: true })
assert.equal(reducedPlan.reducedMotion, true)
assert.equal(reducedPlan.locale, 'en')
assert.equal(reducedPlan.timings.act3AtMs, 0)
assert.equal(reducedPlan.timings.minLoadingMs, 140)

const handoffPlan = resolveWelcomePlan({ active: true, mode: 'handoff', surface: 'work' }, spec)
assert.equal(handoffPlan.mode, 'handoff')
assert.equal(handoffPlan.timings.minLoadingMs, 320)

// 3. Bilingual copy & disabled workbench feedback
const zhFirst = welcomeCopy('zh-CN', 'first', 'companion', false)
assert.match(zhFirst.title, /小鱼塘已就绪/)
assert.match(zhFirst.workDesc, /已停用/)
const enLoading = welcomeCopy('en-US', 'loading', 'work', true)
assert.match(enLoading.title, /Preparing Workbench/)

// 4. Host page readiness checks
const mockWorkLoading = {
  body: { children: [{}] },
  getElementById: () => ({ hidden: true }),
}
assert.equal(isHostPageReady(mockWorkLoading, 'work'), false)

const mockWorkReady = {
  body: { children: [{}] },
  getElementById: id => ({ hidden: id !== 'composer' }),
}
assert.equal(isHostPageReady(mockWorkReady, 'work'), true)

const mockCompHelloLoading = {
  readyState: 'complete',
  body: { textContent: '正在读取首次状态…', children: [{}] },
  getElementById: () => null,
  querySelector: () => null,
}
assert.equal(isHostPageReady(mockCompHelloLoading, 'companion'), false)

const mockCompReady = {
  readyState: 'complete',
  body: { textContent: '悄悄话', children: [{}] },
  getElementById: id => (id === 'chat-input' ? {} : null),
  querySelector: () => null,
}
assert.equal(isHostPageReady(mockCompReady, 'companion'), true)

// 5. Pond ripple & bubble physics stepping
const ripples = [createRipple(100, 120, 90, 1000, 0, 0.3)]
const bubbles = createBubbleBatch(100, 120, 6, 0, () => 0.5)
assert.equal(bubbles.length, 6)
const mid = stepPondState(ripples, bubbles, 500)
assert.equal(mid.ripples.length, 1)
assert.ok(mid.ripples[0].rx > 10 && mid.ripples[0].rx < 90)
assert.equal(mid.particles.length, 6)
assert.ok(mid.particles[0].y < bubbles[0].y)
const expired = stepPondState(ripples, bubbles, 3000)
assert.equal(expired.ripples.length, 0)
assert.equal(expired.particles.length, 0)

// 6. Bundle generation & syntax verification
const dir = mkdtempSync(join(tmpdir(), 'chonkyfish-welcome-test-'))
try {
  buildWelcome(dir, ';window.__TEST_BRIDGE__ = true;')
  const out = join(dir, spec.resources, spec.script)
  assert.ok(existsSync(out), 'welcome bundle exists')
  const size = statSync(out).size
  assert.ok(size > 50_000 && size < 500_000, `bundle size within bounds: ${size}`)
  const code = readFileSync(out, 'utf8')
  new Script(code)
  assert.match(code, /__TEST_BRIDGE__/)
  assert.match(code, /cf-launch-curtain/)
} finally {
  rmSync(dir, { recursive: true, force: true })
}

console.log('PASS desktop welcome choreography, readiness, particles & bundle build')
