import assert from 'node:assert/strict'
import { linkSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { DESKTOP } from '../../../../core/contracts/spec.js'
import { openDatabase } from '../database.js'
import { memoryWorkspace } from '../memories/workspace.js'
import { nextWakeDelayMs, selectStage1, selectStage2, shouldTriggerIncremental } from '../memories/algorithms/select.js'
import { redactSecrets } from '../memories/algorithms/redact.js'
import { parseMemoryCitations } from '../memories/algorithms/citations.js'
import { parseStage1, parseStage2 } from '../memories/algorithms/parse.js'
import { memoryTranscript, memoryReadPrompt, stage1Prompt, stage2Prompt } from '../memories/algorithms/prompts.js'
import { memoryFingerprint, rolloutFiles } from '../memories/algorithms/workspace.js'
import { memoryReadPath } from '../memories/read.js'
import { cleanGeneration } from '../algorithms/text-generation.js'
import { isMemoryMarkdown } from '../memories/algorithms/citations.js'

const files = DESKTOP.files.workMemoryFiles
const limits = DESKTOP.work.memories
const citationLimits = { maxCitations: limits.maxCitations, maxCitationNoteChars: limits.maxCitationNoteChars }
const uuidA = '7daaf45f-5a12-468e-a214-2020d8809920'
const uuidB = '7daaf45f-ffff-468e-a214-2020d8809920'

function tempDirectory(t, prefix = 'cf-memory-test-') {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), prefix))
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }))
  return root
}

function record(threadId = uuidA, overrides = {}) {
  return {
    threadId,
    sourceUpdatedAt: '2026-12-22T10:15:00.000Z',
    rolloutSlug: 'reliable-workflow',
    rolloutSummary: 'Verified the shared workbench behavior.',
    rawMemory: 'Keep the confirmed behavior with its repository path.',
    ...overrides,
  }
}

test('memory selection applies idle, freshness, retry, usage order and stable thread tie-breaks', () => {
  const now = Date.parse('2026-12-22T12:00:00.000Z')
  const candidates = [
    { threadId: uuidB, memoryMode: 'enabled', turnStatus: 'completed', isDraft: false, isChild: false,
      updatedAt: new Date(now - 10 * 60_000).toISOString() },
    { threadId: uuidA, memoryMode: 'enabled', turnStatus: 'completed', isDraft: false, isChild: false,
      updatedAt: new Date(now - 20 * 60_000).toISOString(), stage1: { status: 'failed', sourceUpdatedAt: new Date(now - 30 * 60_000).toISOString(), retryAfter: new Date(now - 1).toISOString() } },
    { threadId: 'draft', memoryMode: 'enabled', turnStatus: 'completed', isDraft: true, isChild: false,
      updatedAt: new Date(now - 10 * 60_000).toISOString() },
    { threadId: 'active', memoryMode: 'enabled', turnStatus: 'running', isDraft: false, isChild: false,
      updatedAt: new Date(now - 10 * 60_000).toISOString() },
  ]
  assert.deepEqual(selectStage1(candidates, now, limits).map(row => row.threadId), [uuidB, uuidA])
  assert.deepEqual(selectStage1(candidates, now, limits, { immediate: true }).map(row => row.threadId), [uuidB, uuidA])

  const attemptTime = new Date(now - 10 * 60_000).toISOString()
  const retryLater = new Date(now + 60_000).toISOString()
  const sameAttempt = { threadId: uuidA, sourceTurnId: 'turn-a', memoryMode: 'enabled', turnStatus: 'completed',
    isDraft: false, isChild: false, updatedAt: attemptTime,
    stage1: { status: 'failed', sourceTurnId: 'turn-a', sourceUpdatedAt: attemptTime, retryAfter: retryLater } }
  assert.deepEqual(selectStage1([sameAttempt], now, limits, { immediate: true }), [])
  assert.deepEqual(selectStage1([{ ...sameAttempt,
    stage1: { ...sameAttempt.stage1, retryAfter: new Date(now - 1).toISOString() } }], now, limits, { immediate: true }).map(row => row.threadId), [uuidA])
  assert.deepEqual(selectStage1([{ ...sameAttempt,
    updatedAt: new Date(now - 9 * 60_000).toISOString() }], now, limits, { immediate: true }).map(row => row.threadId), [uuidA])
  assert.deepEqual(selectStage1([{ ...sameAttempt, sourceTurnId: 'turn-new',
    updatedAt: new Date(now - 9 * 60_000).toISOString() }], now, limits, { immediate: true }).map(row => row.threadId), [uuidA])

  const recent = new Date(now - 2 * 24 * 60 * 60_000).toISOString()
  const cold = new Date(now - 31 * 24 * 60 * 60_000).toISOString()
  const selected = selectStage2([
    { threadId: uuidA, status: 'succeeded', memoryMode: 'enabled', usageCount: 2, generatedAt: recent },
    { threadId: uuidB, status: 'succeeded', memoryMode: 'enabled', usageCount: 2, generatedAt: recent },
    { threadId: 'disabled', status: 'succeeded', memoryMode: 'disabled', usageCount: 99, generatedAt: recent },
    { threadId: 'cold', status: 'succeeded', memoryMode: 'enabled', usageCount: 50, generatedAt: cold },
  ], now, { maxUnusedDays: 30, phase2TopN: 1 })
  assert.deepEqual(selected.map(row => row.threadId), [uuidA])

  // Idle wake delay arms countdown for freshly completed threads and retry backoff.
  const freshCandidate = {
    threadId: uuidA, sourceTurnId: 'turn-fresh', memoryMode: 'enabled', turnStatus: 'completed',
    isDraft: false, isChild: false, updatedAt: new Date(now - 60_000).toISOString(), deltaChars: 120,
  }
  assert.equal(nextWakeDelayMs([freshCandidate], now, limits), limits.idleDelayMs - 60_000)
  assert.equal(shouldTriggerIncremental([freshCandidate], now, limits), false)
  assert.equal(shouldTriggerIncremental([{ ...freshCandidate, deltaChars: limits.incrementalCharThreshold }], now, limits), true)
  assert.equal(shouldTriggerIncremental([
    freshCandidate,
    { ...freshCandidate, threadId: uuidB },
    { ...freshCandidate, threadId: '00000000-0000-4000-8000-000000000003' },
  ], now, limits), true)
})

test('redaction covers credentials and complete multiline environment values without swallowing later logs', () => {
  const input = [
    'set X_TOKEN="line one',
    'line two"',
    'ordinary log line',
    'Authorization: Bearer abcdefghijklmnop',
    'api_key=sk-proj-abcdefghijklmnop',
    'url https://alice:secret@example.invalid/path',
    '-----BEGIN PRIVATE KEY-----',
    'private bytes',
    '-----END PRIVATE KEY-----',
  ].join('\n')
  const clean = redactSecrets(input)
  assert.equal((clean.match(/\[REDACTED_SECRET\]/g) ?? []).length, 5)
  assert.match(clean, /ordinary log line/)
  assert.doesNotMatch(clean, /line one|line two|abcdefgh|sk-proj|alice:secret|private bytes/)

  const unclosed = redactSecrets('set X_TOKEN="unfinished\nordinary log line')
  assert.doesNotMatch(unclosed, /unfinished/)
  assert.match(unclosed, /ordinary log line/)

  const cookieForms = [
    '{Cookie: \'id=json-id-secret; session=json-session-secret\'}',
    '{"Cookie": "id=quoted-id-secret; session=quoted-session-secret"}',
    'Cookie: opaque-cookie-secret',
    'Set-Cookie: sid=set-cookie-secret; Path=/; HttpOnly',
    'Set-Cookie: opaque-set-cookie-secret; Path=/',
    'Cookie: "unclosed-cookie-secret',
  ]
  for (const value of cookieForms) {
    const cleanCookie = redactSecrets(value)
    assert.doesNotMatch(cleanCookie, /json-id-secret|json-session-secret|quoted-id-secret|quoted-session-secret|opaque-cookie-secret|set-cookie-secret|unclosed-cookie-secret/)
    assert.equal(redactSecrets(cleanCookie), cleanCookie)
  }
  assert.equal(redactSecrets(cookieForms[0]), "{Cookie: '[REDACTED_SECRET]'}")
  assert.match(redactSecrets(cookieForms[2]), /^Cookie: \[REDACTED_SECRET\]$/)
  assert.match(redactSecrets(cookieForms[3]), /^Set-Cookie: \[REDACTED_SECRET\]$/)
  assert.match(redactSecrets(cookieForms[4]), /^Set-Cookie: \[REDACTED_SECRET\]$/)
  assert.equal(redactSecrets(cookieForms[5]), 'Cookie: "[REDACTED_SECRET]')
  const authHeader = redactSecrets('{"Authorization":"Bearer json-auth-secret"}')
  assert.doesNotMatch(authHeader, /json-auth-secret/)
  assert.match(authHeader, /"Authorization":"\[REDACTED_SECRET\]"/)
  const spacedJsonHeaders = redactSecrets('{"Cookie" : "spaced-cookie-secret", "Authorization" : "Bearer spaced-auth-secret", "keep" : "tail"}')
  assert.doesNotMatch(spacedJsonHeaders, /spaced-cookie-secret|spaced-auth-secret/)
  assert.match(spacedJsonHeaders, /"keep" : "tail"/)
  const diffHeaders = redactSecrets('+Cookie: added-cookie-secret\n-Authorization: Bearer removed-auth-secret')
  assert.doesNotMatch(diffHeaders, /added-cookie-secret|removed-auth-secret/)
  assert.match(diffHeaders, /^\+Cookie: \[REDACTED_SECRET\]\n-Authorization: \[REDACTED_SECRET\]$/)
  assert.equal(redactSecrets('Basic setup is documented for this project.'), 'Basic setup is documented for this project.')
  const unclosedCli = redactSecrets('--token "unfinished-cli-secret\nordinary log line')
  assert.doesNotMatch(unclosedCli, /unfinished-cli-secret/)
  assert.match(unclosedCli, /ordinary log line/)

  const proseHeader = redactSecrets('This sentence documents Cookie: prose-cookie-secret and keeps the remaining explanation.')
  assert.doesNotMatch(proseHeader, /prose-cookie-secret/)
  assert.match(proseHeader, /and keeps the remaining explanation\./)
  const inlineCookieList = redactSecrets('The Cookie: session=inline-first-secret; cf_clearance=inline-second-secret and this explanation stays.')
  assert.doesNotMatch(inlineCookieList, /inline-first-secret|inline-second-secret/)
  assert.equal(inlineCookieList, 'The Cookie: [REDACTED_SECRET] and this explanation stays.')
})

test('redaction preserves command boundaries and quoted envelopes, and is idempotent', () => {
  const command = [
    'curl --api-key=cli-api-secret --token cli-token-secret --password="quoted-password-secret"',
    '--client-secret="first-line-client-secret',
    'second-line-client-secret" --mode secure',
    "-H 'Cookie: sid=single-session-secret; refresh_token=single-refresh-secret; theme=light' --retry 2",
    '-H "Cookie: csrf=double-csrf-secret; session=double-session-secret" --output response.json',
    '-H "Authorization: OAuth auth-payload-secret" --mode secure',
    'Cookie: sid=header-secret; theme=light',
    'ordinary log line --mode normal',
  ].join('\n')
  const clean = redactSecrets(command)
  for (const secret of [
    'cli-api-secret', 'cli-token-secret', 'quoted-password-secret', 'first-line-client-secret',
    'second-line-client-secret', 'single-session-secret', 'auth-payload-secret',
    'single-refresh-secret', 'double-csrf-secret', 'double-session-secret', 'header-secret',
  ]) assert.doesNotMatch(clean, new RegExp(secret))
  assert.match(clean, /--api-key=\[REDACTED_SECRET\]/)
  assert.match(clean, /--token \[REDACTED_SECRET\]/)
  assert.match(clean, /--password="\[REDACTED_SECRET\]"/)
  assert.match(clean, /--client-secret="\[REDACTED_SECRET\]" --mode secure/)
  assert.match(clean, /'Cookie: \[REDACTED_SECRET\]' --retry 2/)
  assert.match(clean, /"Cookie: \[REDACTED_SECRET\]" --output response\.json/)
  assert.match(clean, /"Authorization: \[REDACTED_SECRET\]" --mode secure/)
  assert.match(clean, /Cookie: \[REDACTED_SECRET\]\nordinary log line --mode normal/)
  assert.equal(redactSecrets(clean), clean)

  const technicalFields = [
    'primary_key: "id"',
    'cache_key: "user:123"',
    'i18n_key: "nav.home"',
    'shortcut_key=Cmd+K',
    'public_key: "ssh-ed25519 AAAA"',
    'token: 4096',
    'token: "4096"',
    'max_token: 8192',
    'cli --key foo --mode dev',
  ].join('\n')
  assert.equal(redactSecrets(technicalFields), technicalFields)
  assert.match(redactSecrets('secret_key=my-secret-value'), /secret_key=\[REDACTED_SECRET\]/)
  assert.match(redactSecrets('access_token: 123456'), /access_token: \[REDACTED_SECRET\]/)

  const escapedArgument = String.raw`--token escaped\ whitespace" with quote"' and' --mode keep`
  const escapedClean = redactSecrets(escapedArgument)
  assert.equal(escapedClean, '--token [REDACTED_SECRET] --mode keep')
  const equalsDashArgument = redactSecrets(String.raw`--token=--synthetic-flag\ with-space --mode keep`)
  assert.equal(equalsDashArgument, '--token=[REDACTED_SECRET] --mode keep')
  const multilineArgument = redactSecrets('--token "first line secret\nsecond line secret" --mode keep')
  assert.equal(multilineArgument, '--token "[REDACTED_SECRET]" --mode keep')
})

test('citation protocol removes only a final valid control block and preserves fenced examples while streaming', () => {
  const fenced = [
    'Example:',
    '```xml',
    '<fish-mem-citation>',
    '<citation_entries>',
    'MEMORY.md:1-2|note=[example]',
    '</citation_entries>',
    '<thread_ids>',
    uuidA,
    '</thread_ids>',
    '</fish-mem-citation>',
    '```',
  ].join('\n')
  assert.deepEqual(parseMemoryCitations(fenced, files, citationLimits, { streaming: true }), {
    text: fenced, entries: [], threadIds: [],
  })

  const partialCode = '```xml\n<fish-mem-'
  assert.equal(parseMemoryCitations(partialCode, files, citationLimits, { streaming: true }).text, partialCode)

  const response = fenced + '\n\n<fish-mem-citation>\n<citation_entries>\n' +
    'MEMORY.md:2-4|note=[supported preference]\n' +
    'rollout_summaries/2026-12-22-7daaf45f-reliable-workflow.md:1-3|note=[verified workflow]\n' +
    '../outside.md:1-2|note=[invalid]\n' +
    '</citation_entries>\n<thread_ids>\n' + uuidA + '\ninvalid\n' + uuidB + '\n' +
    '</thread_ids>\n</fish-mem-citation>'
  const parsed = parseMemoryCitations(response, files, citationLimits)
  assert.equal(parsed.text, fenced)
  assert.deepEqual(parsed.entries.map(entry => entry.path), [
    files.index, files.rollouts + '/2026-12-22-7daaf45f-reliable-workflow.md',
  ])
  assert.deepEqual(parsed.threadIds, [uuidA, uuidB])

  const malformed = 'Answer\n<fish-mem-citation>\nnot the citation protocol\n</fish-mem-citation>'
  assert.deepEqual(parseMemoryCitations(malformed, files, citationLimits).entries, [])
})

test('prompts and strict model parsers remove secrets before sending or writing', () => {
  const transcript = memoryTranscript([
    { role: 'user', text: 'set X_TOKEN="sensitive value\ncontinued value"' },
    { role: 'assistant', text: 'Done. data:image/png;base64,QUJDREVGRw==' },
  ], files, { ...limits, maxInputChars: 1000 })
  assert.doesNotMatch(transcript, /sensitive value|continued value|QUJDREVGRw/)
  assert.match(transcript, /\[REDACTED_SECRET\]/)
  assert.match(stage1Prompt({ transcript, projectPath: 'https://me:secret@example.invalid/repo' }), /\[REDACTED_SECRET\]/)
  assert.doesNotMatch(stage2Prompt({ diff: 'api_key=super-secret', memoryMd: '', memorySummaryMd: '' }, files), /super-secret/)

  const evidence = "curl --api-key=prompt-api-secret --token prompt-escaped\\ space\" inner\"' last' --token=--prompt-flag\\ with-space -H 'Cookie: sid=prompt-cookie-secret; refresh=prompt-refresh-secret' -H '{\"Authorization\":\"Bearer prompt-auth-secret\"}' --output result.json\n" +
    'The Cookie: session=prompt-inline-cookie; cf_clearance=prompt-inline-clearance and is followed by retained explanation.'
  const prompt1 = stage1Prompt({ transcript: evidence, projectPath: '/workspace/demo' })
  const prompt2 = stage2Prompt({ diff: evidence, memoryMd: '', memorySummaryMd: '' }, files)
  assert.doesNotMatch(prompt1, /prompt-api-secret|prompt-escaped|prompt-flag|prompt-cookie-secret|prompt-refresh-secret|prompt-auth-secret|prompt-inline-cookie|prompt-inline-clearance/)
  assert.doesNotMatch(prompt2, /prompt-api-secret|prompt-escaped|prompt-flag|prompt-cookie-secret|prompt-refresh-secret|prompt-auth-secret|prompt-inline-cookie|prompt-inline-clearance/)
  assert.match(prompt1, /is followed by retained explanation/)
  assert.match(prompt2, /is followed by retained explanation/)
  assert.match(prompt1, /--output result\.json/)
  assert.match(prompt2, /--output result\.json/)
  assert.match(prompt1, /--api-key=\[REDACTED_SECRET\]/)
  assert.match(prompt2, /Cookie: \[REDACTED_SECRET\]/)
  assert.match(memoryReadPrompt({ basePath: '/private/fish', summary: 'API_KEY=private-value' }, files, limits), /\[REDACTED_SECRET\]/)
  assert.doesNotMatch(memoryReadPrompt({ basePath: '/private/fish', summary: 'plain' }, files, limits), /^<fish_memory>/)
  assert.match(stage2Prompt({ diff: '', memoryMd: '', memorySummaryMd: '' }, files, limits),
    new RegExp(String(limits.maxMemoryMdBytes)))

  assert.equal(cleanGeneration('title', '```json\n{"a":1}\n```', 100), undefined)
  assert.equal(cleanGeneration('memory', '```json\n{"a":1}\n```', 100), '```json\n{"a":1}\n```')

  const stage1 = parseStage1('```json\n' + JSON.stringify({ rollout_summary: 'API_KEY=phase-one-secret', rollout_slug: 'Fact Check', raw_memory: 'TOKEN=raw-secret' }) + '\n```', limits)
  assert.match(stage1.rolloutSummary, /\[REDACTED_SECRET\]/)
  assert.match(stage1.rawMemory, /\[REDACTED_SECRET\]/)
  assert.doesNotMatch(JSON.stringify(stage1), /phase-one-secret|raw-secret/)
  assert.equal(parseStage1('```\n' + JSON.stringify({ rollout_summary: 'Durable fact', rollout_slug: '记忆整理', raw_memory: 'Keep fact' }) + '\n```', limits).rolloutSlug, 'memory')
  assert.throws(() => parseStage1('{"rollout_summary":"","rollout_slug":"non-empty","raw_memory":""}', limits))
  assert.throws(() => parseStage1('{"rollout_summary":"x","rollout_slug":"x","raw_memory":"x","extra":true}', limits))

  const stage2 = parseStage2('```json\n' + JSON.stringify({ noOp: false, memoryMd: 'TOKEN=write-secret', memorySummaryMd: 'API_KEY=write-secret-2' }) + '\n```', limits)
  assert.match(stage2.memoryMd, /\[REDACTED_SECRET\]/)
  assert.doesNotMatch(JSON.stringify(stage2), /write-secret/)
  const oversizedStage2 = parseStage2(JSON.stringify({ noOp: false, memoryMd: '汉'.repeat(100), memorySummaryMd: '字'.repeat(100) }),
    { maxMemoryMdBytes: 10, maxSummaryMdBytes: 7 })
  assert.ok(Buffer.byteLength(oversizedStage2.memoryMd) <= 10)
  assert.ok(Buffer.byteLength(oversizedStage2.memorySummaryMd) <= 7)
  assert.deepEqual(parseStage2('{"noOp":true,"memoryMd":"","memorySummaryMd":""}', limits), {
    noOp: true, memoryMd: '', memorySummaryMd: '',
  })
  assert.throws(() => parseStage2('{"noOp":false,"memoryMd":"","memorySummaryMd":""}', limits))
})

test('rollout artifacts are threadId-stable and fingerprint input order independent', () => {
  const collisionA = record(uuidA)
  const collisionB = record(uuidB, { rolloutSlug: 'different-fact', rawMemory: 'Second source.' })
  const first = rolloutFiles([collisionB, collisionA], files, limits)
  const second = rolloutFiles([collisionA, collisionB], files, limits)
  assert.deepEqual(first, second)
  assert.ok(Object.keys(first).includes(files.rollouts + '/2026-12-22-' + uuidA + '-reliable-workflow.md'))
  assert.ok(Object.keys(first).includes(files.rollouts + '/2026-12-22-' + uuidB + '-different-fact.md'))
  assert.equal(memoryFingerprint(first), memoryFingerprint(second))
  assert.throws(() => rolloutFiles([record('not-a-uuid')], files, limits))
})

test('schema 30 upgrades to the current work schema while retaining data and initializing memory generations', t => {
  const directory = tempDirectory(t, 'cf-memory-migration-')
  const store = openDatabase(directory)
  const { db } = store
  const projectId = 'project-memory-test'
  const threadId = uuidA
  const turnId = 'turn-memory-test'
  db.prepare('INSERT INTO project(id,name,path,device,inode) VALUES(?,?,?,?,?)')
    .run(projectId, 'Memory fixture', join(directory, 'repo'), 'device', 'inode')
  db.prepare('INSERT INTO thread(id,projectId,provider,draft,updatedAt) VALUES(?,?,?,?,?)')
    .run(threadId, projectId, 'codex', 'preserve this draft', '2026-12-22T10:00:00.000Z')
  db.prepare('INSERT INTO turn(id,threadId,inputId,status,error,updatedAt) VALUES(?,?,?,?,?,?)')
    .run(turnId, threadId, 'input-memory-test', 'completed', '', '2026-12-22T10:00:00.000Z')
  db.prepare('INSERT INTO message(id,threadId,turnId,role,title,text,status) VALUES(?,?,?,?,?,?,?)')
    .run('message-memory-test', threadId, turnId, 'user', '', 'preserve this message', 'completed')
  store.close()

  const databasePath = join(directory, DESKTOP.files.workDirectory, DESKTOP.files.workStore)
  const legacy = new DatabaseSync(databasePath)
  legacy.exec(`
    DROP INDEX memory_stage1_phase2;
    DROP TABLE memoryStage1;
    DROP TABLE memoryJob;
    ALTER TABLE settings DROP COLUMN useMemories;
    ALTER TABLE settings DROP COLUMN generateMemories;
    ALTER TABLE thread DROP COLUMN memoryMode;
    ALTER TABLE message DROP COLUMN memoryCitations;
    PRAGMA user_version = 30;
  `)
  if (legacy.prepare('PRAGMA table_info(turn)').all().some(column => column.name === 'memoryGeneration')) {
    legacy.exec('ALTER TABLE turn DROP COLUMN memoryGeneration')
  }
  legacy.close()

  const migrated = openDatabase(directory)
  t.after(() => migrated.close())
  assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version, DESKTOP.work.schema)
  assert.equal(migrated.db.prepare('SELECT draft FROM thread WHERE id=?').get(threadId).draft, 'preserve this draft')
  assert.equal(migrated.db.prepare('SELECT text FROM message WHERE id=?').get('message-memory-test').text, 'preserve this message')
  assert.equal(migrated.db.prepare('SELECT memoryMode FROM thread WHERE id=?').get(threadId).memoryMode, 'enabled')
  const settings = migrated.db.prepare('SELECT useMemories,generateMemories FROM settings').get()
  assert.deepEqual({ ...settings }, { useMemories: 1, generateMemories: 1 })
  assert.equal(migrated.db.prepare("SELECT status FROM memoryJob WHERE id='phase2'").get().status, 'idle')
  assert.equal(migrated.db.prepare("SELECT generation FROM memoryJob WHERE id='phase2'").get().generation, 0)
  assert.equal(migrated.db.prepare('SELECT memoryGeneration FROM turn WHERE id=?').get(turnId).memoryGeneration, 0)
  assert.ok(migrated.db.prepare('PRAGMA table_info(memoryStage1)').all().some(column => column.name === 'sourceTurnId'))
  assert.ok(migrated.db.prepare('PRAGMA table_info(memoryStage1)').all().some(column => column.name === 'attemptStatus'))
  assert.ok(migrated.db.prepare('PRAGMA table_info(turn)').all().some(column => column.name === 'memoryEligible'))
  assert.equal(migrated.db.prepare('PRAGMA table_info(memoryStage1)').all().some(column => column.name === 'leaseOwner'), false)
  assert.equal(migrated.db.prepare('PRAGMA table_info(memoryJob)').all().some(column => column.name === 'leaseOwner'), false)
  assert.equal(migrated.db.prepare('SELECT count(*) AS count FROM memoryStage1').get().count, 0)
})

test('workspace publishes derived cache atomically, uses pure JS diff, self-heals corrupt baseline, and clears on reset', async t => {
  const desktopDir = tempDirectory(t)
  const workspace = memoryWorkspace(desktopDir)
  assert.equal(isMemoryMarkdown(files.baseline, files), false)
  assert.equal(existsSync(join(workspace.basePath, DESKTOP.files.gitMetadata)), false, 'must not create a fake .git directory')
  assert.equal(workspace.watermark([record(uuidA, { rolloutSummary: 'first\r\nsecond\u0001' })]),
    workspace.watermark([record(uuidA, { rolloutSummary: 'first\nsecond' })]))

  const result = workspace.prepare([record()])
  assert.match(result.diff, /rollout_summaries/)
  assert.doesNotMatch(result.diff, new RegExp(desktopDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  assert.ok(result.watermark)
  assert.equal(existsSync(join(workspace.basePath, files.raw)), false, 'prepare does not publish evidence')
  result.publish({ memoryMd: '', memorySummaryMd: '' })
  assert.equal(existsSync(join(workspace.basePath, files.baseline)), true, 'baseline lives directly in memories/')
  assert.deepEqual(workspace.publishedThreadIds(0, result.watermark, [record(), record(uuidB)]), [uuidA],
    'an additive colliding short ID keeps the original A projection eligible')
  assert.equal(workspace.publishedThreadIds(0, result.watermark, [record(uuidA, {
    sourceUpdatedAt: '2026-12-23T10:15:00.000Z', rawMemory: 'new accepted extract',
  })]), null, 'a replacement extract for the same thread invalidates the old publication')
  assert.match(workspace.readFile(files.raw), /Keep the confirmed behavior/)
  assert.equal(workspace.status().hasMemoryMd, false)
  if (process.platform !== 'win32') {
    assert.equal((await import('node:fs')).statSync(workspace.basePath).mode & 0o777, 0o700)
    assert.equal((await import('node:fs')).statSync(join(workspace.basePath, files.raw)).mode & 0o777, 0o600)
  }

  const clean = workspace.prepare([record()])
  assert.equal(clean.diff, '')
  assert.equal(clean.requiresFreshMemory, false)
  assert.equal(clean.commit(), result.watermark)

  const rollouts = join(workspace.basePath, files.rollouts)
  const misc = join(rollouts, 'editor-note.txt')
  writeFileSync(misc, 'safe miscellaneous file', { mode: 0o600 })
  assert.equal(workspace.status().hasMemoryMd, false, 'safe non-rollout files do not invalidate the published snapshot')
  const cleanup = workspace.prepare([record(uuidA, { rawMemory: 'cleanup stale miscellaneous files' })])
  cleanup.publish({ memoryMd: '', memorySummaryMd: '' })
  assert.equal(existsSync(misc), false, 'safe miscellaneous files are removed during a rollout sync')

  const updated = workspace.prepare([record(uuidA, { rawMemory: 'updated source content' })])
  assert.match(updated.diff, /\+Thread:/)
  assert.equal(updated.requiresFreshMemory, false)
  assert.deepEqual(updated.publishedThreadIds, [uuidA])
  updated.publish({ memoryMd: 'Use API_KEY=private-index-secret for local setup.', memorySummaryMd: 'TOKEN=private-summary-secret' })
  assert.doesNotMatch(workspace.readFile(files.index), /private-index-secret/)
  assert.doesNotMatch(workspace.readFile(files.summary), /private-summary-secret/)
  assert.match(workspace.readFile(files.index), /\[REDACTED_SECRET\]/)

  const invalid = workspace.prepare([record(uuidA, { rawMemory: 'updated source content' })])
  assert.throws(() => invalid.publish({ memoryMd: 'only one file', memorySummaryMd: '' }))
  const maxIndex = '\\'.repeat(limits.maxMemoryMdBytes)
  const maxed = workspace.prepare([record(uuidA, { rawMemory: 'updated source content' })])
  maxed.publish({ memoryMd: maxIndex, memorySummaryMd: 'Within the small summary limit.' })
  assert.equal(Buffer.byteLength(workspace.readFile(files.index)), limits.maxMemoryMdBytes + 1)

  // Corrupt baseline is treated as unpublished rather than locking reads or blocking rebuild.
  writeFileSync(join(workspace.basePath, files.baseline), '{not-json', { mode: 0o600 })
  assert.equal(workspace.isPublished(0, maxed.watermark), false)
  assert.equal(workspace.status().hasMemoryMd, false)
  const rebuilt = workspace.prepare([record(uuidA, { rawMemory: 'updated source content' })])
  assert.equal(rebuilt.requiresFreshMemory, true)
  rebuilt.publish({ memoryMd: 'Rebuilt after corruption.', memorySummaryMd: 'Rebuilt summary.' })
  assert.equal(workspace.readFile(files.index), 'Rebuilt after corruption.\n')

  // Reset invalidates baseline cache and any in-flight prepare handle.
  const inflight = workspace.prepare([record(uuidB, { rawMemory: 'second source' })])
  const reset = workspace.reset()
  assert.equal(reset.bytes, 0)
  assert.equal(reset.hasMemoryMd, false)
  assert.equal(existsSync(join(workspace.basePath, files.baseline)), false)
  assert.equal(workspace.isPublished(0, rebuilt.watermark), false)
  assert.throws(() => inflight.publish({ memoryMd: 'Late.', memorySummaryMd: 'Late.' }), /目录已重置/)
})

test('validCitations uses stripped trailing newline line count and caches per file path', t => {
  const reads = []
  const directory = tempDirectory(t, 'cf-memory-citations-')
  const store = openDatabase(directory)
  t.after(() => store.close())
  const read = memoryReadPath({
    db: store.db,
    enabled: () => true,
    workspace: {
      basePath: directory,
      baselineKey: () => 'v1',
      publishedThreadIds: () => [uuidA],
      readFile: path => {
        reads.push(path)
        return path === files.index ? 'line 1\nline 2\n' : ''
      },
    },
  })
  store.db.prepare("UPDATE memoryJob SET watermark='wm' WHERE id='phase2'").run()
  const result = read.validCitations([
    { path: files.index, startLine: 1, endLine: 2, note: 'valid' },
    { path: files.index, startLine: 1, endLine: 3, note: 'off-by-one past final newline' },
  ])
  assert.deepEqual(result.map(entry => entry.endLine), [2])
  assert.deepEqual(reads, [files.index])
})

test('workspace rejects traversal, symlinked directories/files, and oversized previews', async t => {
  const desktopDir = tempDirectory(t, 'cf-memory-paths-')
  const source = record()
  const workspace = memoryWorkspace(desktopDir)
  const prepared = workspace.prepare([source])
  prepared.publish({ memoryMd: '', memorySummaryMd: '' })
  assert.throws(() => workspace.readFile('../secret.md'), /路径无效/)
  assert.throws(() => workspace.readFile(files.rollouts + '/../../secret.md'), /路径无效/)
  assert.throws(() => workspace.readFile(files.baseline), /路径无效/)

  if (process.platform !== 'win32') {
    const outside = join(desktopDir, 'outside')
    mkdirSync(outside, { mode: 0o700 })
    writeFileSync(join(outside, 'escape.md'), 'private outside', { mode: 0o600 })
    const rollouts = join(workspace.basePath, files.rollouts)
    rmSync(rollouts, { recursive: true, force: true })
    symlinkSync(outside, rollouts, 'dir')
    assert.throws(() => workspace.readFile(files.rollouts + '/2026-12-22-7daaf45f-safe.md'), /目录不可用/)
    rmSync(rollouts)
    mkdirSync(rollouts, { mode: 0o700 })
    symlinkSync(join(outside, 'escape.md'), join(workspace.basePath, files.index))
    assert.throws(() => workspace.readFile(files.index), /目录不可用/)
    rmSync(join(workspace.basePath, files.index))
    const hardlinkSource = join(outside, 'hardlink-source')
    const hardlinkTarget = join(rollouts, 'misc-hardlink')
    writeFileSync(hardlinkSource, 'outside linked file', { mode: 0o600 })
    linkSync(hardlinkSource, hardlinkTarget)
    assert.throws(() => workspace.status(), /目录不可用/)
    rmSync(hardlinkTarget)
    writeFileSync(join(workspace.basePath, files.index), 'x'.repeat(limits.maxMemoryMdBytes + 2), { mode: 0o600 })
    assert.throws(() => workspace.readFile(files.index), /预览上限/)
  }
})
