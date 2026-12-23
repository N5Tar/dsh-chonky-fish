import { DESKTOP } from '../../../../core/contracts/spec.js'
import { webAddress } from './jev-policy.js'
import { extractQueryTerms, relevanceScore } from './jev-compress.js'

const defaults = DESKTOP.work.browserControl.jev
const clean = (x, n = 100) => String(x || '').replace(/[\s\x00-\x1f]+/g, ' ').replace(/[<>]/g, '').trim().slice(0, n)

// Safe dismiss phrases explicitly allowed for closing informational dialogs/banners when allowWrite=false.
const safeDismissPattern = /(?:确认关闭(?:提示|弹窗|通知)?$|关闭提示|关闭弹窗|关闭通知|确认取消|知道了|我已知晓|不再提示|confirm\s+close\s+(?:dialog|modal|notice|banner|alert)|dismiss\s+(?:notice|dialog|banner|alert))/i

// Read-only select/toggle semantics allowed when allowWrite=false.
const safeFilterControlPattern = /(?:筛选|过滤|排序|搜索|查找|每页|显示|视图|语言|主题|分页|\b(?:filter|sort|search|query|view|page\s*size|rows|language|theme)\b)/i

// Destructive or state-mutating control semantics unconditionally blocked when allowWrite=false.
const writeControlPattern = /(?:删除|移除|清空|清除|销毁|注销|解绑|吊销|重置|发布|上线|支付|付款|结账|下单|购买|转账|充值|提交|保存|发送|新建|创建|添加|编辑|修改|更新|合并|归档|审批|批准|驳回|拒绝|授权|应用更改|确认删除|关闭(?:工单|账号|订单|任务|项目|议题|会话))|\b(?:delete|remove|clear\s+all|destroy|drop|purge|revoke|reset|publish|deploy|pay|checkout|purchase|buy|transfer|submit|save|send|post|create|add\s+new|update|merge|archive|approve|reject|apply|grant|confirm\s+delete|close\s+(?:account|ticket|issue|order|project))\b/i

export function hasGoalRequest(input) {
  return Boolean(
    input &&
    (input.operation === 'execute' ||
      ((input.operation === 'open' || input.operation === 'act') &&
        (input.goal !== undefined || input.doneWhen !== undefined))),
  )
}

export function validateGoalRequest(input, limits = defaults) {
  if (!input || typeof input !== 'object') throw Error('Invalid goal execution request')
  if (typeof input.goal !== 'string' || !input.goal.trim() || input.goal.includes('\0') || input.goal.length > limits.maxGoalChars) {
    throw Error('goal must be a non-empty string (<= ' + limits.maxGoalChars + ' chars)')
  }
  if (typeof input.doneWhen !== 'string' || !input.doneWhen.trim() || input.doneWhen.includes('\0') || input.doneWhen.length > limits.maxDoneWhenChars) {
    throw Error('doneWhen must be a non-empty string (<= ' + limits.maxDoneWhenChars + ' chars)')
  }
  if (input.constraints !== undefined) {
    if (!Array.isArray(input.constraints) || input.constraints.length > limits.maxConstraints ||
        input.constraints.some(c => typeof c !== 'string' || !c.trim() || c.includes('\0') || c.length > limits.maxConstraintChars)) {
      throw Error('constraints must be an array of up to ' + limits.maxConstraints + ' non-empty strings')
    }
  }
  if (input.allowWrite !== undefined && typeof input.allowWrite !== 'boolean') {
    throw Error('allowWrite must be a boolean')
  }
  if (input.returnScreenshot !== undefined && typeof input.returnScreenshot !== 'boolean') {
    throw Error('returnScreenshot must be a boolean')
  }
  if (input.maxSteps !== undefined) {
    if (!Number.isInteger(input.maxSteps) || input.maxSteps < 1 || input.maxSteps > limits.maxGoalSteps) {
      throw Error('maxSteps must be an integer between 1 and ' + limits.maxGoalSteps)
    }
  }
  if (input.timeoutMs !== undefined) {
    const minMs = limits.minGoalTimeoutMs ?? defaults.minGoalTimeoutMs
    if (!Number.isInteger(input.timeoutMs) || input.timeoutMs < minMs || input.timeoutMs > limits.maxGoalTimeoutMs) {
      throw Error('timeoutMs must be an integer between ' + minMs + ' and ' + limits.maxGoalTimeoutMs)
    }
  }
  if (input.inputs !== undefined) {
    if (!input.inputs || typeof input.inputs !== 'object' || Array.isArray(input.inputs)) {
      throw Error('inputs must be a key-value string object')
    }
    const entries = Object.entries(input.inputs)
    const maxEntries = limits.maxInputEntries ?? defaults.maxInputEntries
    const maxValChars = limits.maxInputValueChars ?? defaults.maxInputValueChars
    if (entries.length > maxEntries) {
      throw Error('inputs supports at most ' + maxEntries + ' entries')
    }
    for (const [k, v] of entries) {
      if (!k.trim() || typeof v !== 'string' || v.includes('\0') || v.length > maxValChars) {
        throw Error('inputs values must be strings (<= ' + maxValChars + ' chars)')
      }
    }
  }
  if (input.url !== undefined && !webAddress(input.url)) {
    throw Error('Invalid URL')
  }
  return {
    goal: input.goal.trim(),
    doneWhen: input.doneWhen.trim(),
    constraints: (input.constraints || []).map(c => c.trim()),
    allowWrite: input.allowWrite === true,
    maxSteps: input.maxSteps ?? limits.defaultMaxSteps,
    timeoutMs: input.timeoutMs ?? limits.defaultTimeoutMs,
    returnScreenshot: input.returnScreenshot === true,
    inputs: input.inputs || {},
  }
}

// Deterministically extract typed field values from goal prose and explicit inputs map.
export function extractGoalInputs(goal, explicitInputs = {}) {
  const result = {
    username: '',
    password: '',
    search: '',
    values: new Map(),
    quoted: [],
  }
  for (const [k, v] of Object.entries(explicitInputs || {})) {
    const key = k.toLowerCase().trim()
    result.values.set(key, v)
    if (/user|account|email|账号|用户名|邮箱/.test(key)) result.username ||= v
    if (/pass|pwd|密码/.test(key)) result.password ||= v
    if (/search|query|keyword|搜索|筛选/.test(key)) result.search ||= v
  }
  const text = String(goal || '')
  // Match compact credential pairs like "用 admin/secret123 登录" or "with user@a.com / pass123"
  const credPair = text.match(/(?:用|使用|with|account|账号|登录[^A-Za-z0-9]{0,6})\s*([A-Za-z0-9._@+-]{2,64})\s*\/\s*([^\s,，。;；"”'’]{2,64})/i)
  if (credPair) {
    result.username ||= credPair[1]
    result.password ||= credPair[2]
  }
  const userMatch = text.match(/(?:用户名|账号|username|user|email)\s*(?:为|是|:|：|=)?\s*["“']?([^\s,，。;；"”']{1,64})["”']?/i)
  if (userMatch) result.username ||= userMatch[1]
  const passMatch = text.match(/(?:密码|password|pwd)\s*(?:为|是|:|：|=)?\s*["“']?([^\s,，。;；"”']{1,64})["”']?/i)
  if (passMatch) result.password ||= passMatch[1]
  const searchMatch = text.match(/(?:搜索|筛选|查找|search(?:\s+for)?|filter(?:\s+by)?)\s*["“「']([^"”」'\n]{1,80})["”」']/i)
  if (searchMatch) result.search ||= searchMatch[1]

  for (const m of text.matchAll(/["“「『']([^"”」』'\n]{1,80})["”」』']/g)) {
    const value = m[1].trim()
    if (value && !result.quoted.includes(value)) result.quoted.push(value)
  }
  return result
}

export function matchInputValue(node, extracted) {
  const name = clean(node.name, 100).toLowerCase()
  const role = String(node.role || '').toLowerCase()
  // 1. Explicit caller-provided inputs take priority (forward match only, never k.includes(name)).
  for (const [k, v] of extracted.values.entries()) {
    if (name === k || (k.length >= 2 && name.includes(k))) return v
  }
  // 2. Goal-prose convenience slots (strictly scoped to matching field types).
  if (role === 'password' || /(?:密码|password|passwd|pwd)/i.test(name)) {
    return extracted.password || ''
  }
  if (/用户名|账号|邮箱|手机|username|account|email|login/.test(name)) {
    return extracted.username || ''
  }
  if (role === 'searchbox' || /搜索|查找|筛选|过滤|search|filter|query/.test(name)) {
    return extracted.search || ''
  }
  return ''
}

export function isLoginContext(frame) {
  const url = frame?.url || ''
  if (/\/(?:register|sign-?up|settings|security|password|delete)(?:[/?#]|$)/i.test(url)) return false
  const nodes = frame?.nodes || []
  const isLoginUrl = /\/(?:login|signin|sign-in)(?:[/?#]|$)/i.test(url)
  const hasEditablePassword = nodes.some(n =>
    n.editable && (n.role === 'password' || /(?:密码|password|passwd)/i.test(n.name || '')),
  )
  const hasLoginSubmit = nodes.some(n =>
    !n.editable && /^(?:登录|登入|sign\s*in|log\s*in)$/i.test(clean(n.name, 60)),
  )
  if (hasEditablePassword && (isLoginUrl || hasLoginSubmit)) return true
  return isLoginUrl && nodes.some(n => n.editable)
}

export function isWriteAction(node, action, frame) {
  if (!node) return false
  if (action === 'scroll' || action === 'wait' || action === 'back' || action === 'navigate') return false
  const label = clean(node.name, 120)
  if (action === 'type') {
    // Allow typing into login fields and search/filter boxes when allowWrite=false.
    if (node.role === 'password' || node.sensitive === true || node.role === 'searchbox') return false
    if (/用户名|账号|邮箱|密码|搜索|筛选|过滤|查找|user|email|pass|search|filter|query/i.test(label)) return false
    if (isLoginContext(frame)) return false
    return true
  }
  if (action === 'select' || node.checkable) {
    // Selects and checkboxes/switches mutate state unless clearly read-only filter/sort/view controls.
    if (isLoginContext(frame) && /(?:记住|remember|保持登录|keep\s+signed)/i.test(label)) return false
    return !safeFilterControlPattern.test(label)
  }
  if (!label) return false
  if (isLoginContext(frame) && /^(?:登录|登入|sign\s*in|log\s*in|submit|继续|continue)$/i.test(label)) return false
  if (writeControlPattern.test(label)) return true
  if (safeDismissPattern.test(label)) return false
  return false
}

function uniqueLabel(seen, base) {
  let label = base
  for (let n = 2; seen.has(label); n++) label = base + ' #' + n
  seen.add(label)
  return label
}

// Build the controlled, schema-validated action candidates for one micro-loop step.
export function buildGoalCandidates(compressed, frame, {
  goal,
  doneWhen,
  constraints = [],
  allowWrite = false,
  extractedInputs,
  blockedKeys = new Set(),
  canGoBack = false,
  stepIndex = 0,
}) {
  const seen = new Set()
  const actions = []
  const query = extractQueryTerms([goal, doneWhen, ...constraints].join(' '))
  const allNodes = compressed?.nodes || []
  let rawPageUrl = null
  try { if (frame?.url) rawPageUrl = new URL(frame.url) } catch {}

  // When a true modal dialog is open, focus interactive actions on the overlay so background
  // controls obscured by the backdrop are never mis-clicked.
  const modalNodes = compressed?.hasModal
    ? allNodes.filter(n => n.region === 'modal')
    : []
  const nodes = modalNodes.length ? modalNodes : allNodes

  // Check whether there are unfilled editable inputs matching extracted goal values (e.g. login form).
  const pendingTyped = []
  for (const node of nodes) {
    if (!node?.ref || !node.editable) continue
    const region = node.region || 'main'
    const name = clean(node.name, 80)
    if (!name) continue
    const value = matchInputValue(node, extractedInputs)
    if (!value || clean(node.value, 160) === clean(value, 160)) continue
    const masked = node.role === 'password' || node.sensitive === true
    const stableKey = 'type|' + region + '|' + name + '|' + (masked ? 'MASKED' : value)
    if (blockedKeys.has(stableKey)) continue
    pendingTyped.push({ node, region, name, value, masked, stableKey })
  }
  const deferLoginSubmit = isLoginContext(frame) && pendingTyped.length > 0

  // 1. Interactive UI actions from compressed, region-tagged controls.
  // When multiple matched fields on a login form are still empty, present the next unfilled
  // field in document order so calibrated probabilities do not split 50/50 across equally valid inputs.
  const typedToOffer = deferLoginSubmit ? pendingTyped.slice(0, 1) : pendingTyped
  for (const item of typedToOffer) {
    const { node, region, name, value, masked, stableKey } = item
    const writeRisk = isWriteAction(node, 'type', frame)
    const label = uniqueLabel(seen,
      masked
        ? '[' + region + '] enter provided password into ' + name +
          (writeRisk && !allowWrite ? ' [WRITE-GUARDED]' : '')
        : '[' + region + '] type "' + clean(value, 32) + '" into ' + name +
          (writeRisk && !allowWrite ? ' [WRITE-GUARDED]' : ''))
    actions.push({
      op: 'type', action: 'type', ref: node.ref, role: node.role, sensitive: masked, name, region,
      text: value, clear: true, writeRisk, stableKey, label,
    })
  }

  for (const node of nodes) {
    if (!node?.ref || node.editable) continue
    const region = node.region || 'main'
    const name = clean(node.name, 80)
    if (!name) continue

    if (node.selectable && Array.isArray(node.options) && node.options.length) {
      const matchedOpt = node.options.find(opt => {
        const lower = opt.toLowerCase()
        return query.phrases.some(p => lower.includes(p)) || query.terms.some(t => lower.includes(t))
      })
      if (matchedOpt && clean(node.value, 100) !== matchedOpt) {
        const stableKey = 'select|' + region + '|' + name + '|' + matchedOpt
        if (!blockedKeys.has(stableKey)) {
          const writeRisk = isWriteAction(node, 'select', frame)
          const label = uniqueLabel(seen,
            '[' + region + '] select "' + clean(matchedOpt, 40) + '" in ' + name +
            (writeRisk && !allowWrite ? ' [WRITE-GUARDED]' : ''))
          actions.push({
            op: 'select', action: 'select', ref: node.ref, role: node.role, name, region,
            values: [matchedOpt], writeRisk, stableKey, label,
          })
        }
      }
      continue
    }

    if (node.href && rawPageUrl) {
      if (!webAddress(node.href)) continue
      try {
        const dest = new URL(node.href)
        // Skip exact non-hash self-links (e.g. active sidebar item pointing to current URL),
        // while preserving hash-router SPA links (#/route) and in-page # anchors.
        if (!dest.hash && !rawPageUrl.hash && dest.href === rawPageUrl.href) continue
      } catch { continue }
    }
    if (deferLoginSubmit && /(?:登录|登入|sign\s*in|log\s*in|submit)/i.test(name)) continue

    const stableKey = 'click|' + region + '|' + (node.role || '') + '|' + name
    if (blockedKeys.has(stableKey)) continue
    const writeRisk = isWriteAction(node, 'click', frame)
    let suffix = ''
    if (node.checkable) suffix = node.checked ? ' (checked)' : ' (unchecked)'
    const label = uniqueLabel(seen,
      '[' + region + '] click ' + name + suffix +
      (writeRisk && !allowWrite ? ' [WRITE-GUARDED]' : ''))
    actions.push({
      op: 'click', action: 'click', ref: node.ref, role: node.role, name, region,
      writeRisk, stableKey, label,
      score: relevanceScore(node, query),
    })
  }

  // 2. Exploration & recovery actions (scroll, wait, back, Escape fallback when modal has no close button).
  const modalHasCloseBtn = modalNodes.some(n => /(?:关闭|取消|确认|知道|跳过|close|cancel|dismiss|ok)/i.test(n.name || ''))
  if (compressed?.hasModal && !modalHasCloseBtn && !blockedKeys.has('press|Escape')) {
    actions.push({
      op: 'press', action: 'press', key: 'Escape', region: 'modal', name: 'Escape',
      label: uniqueLabel(seen, '[modal] press Escape to close dialog'),
      actionKey: 'press|Escape',
    })
  }
  const hasFoldedSidebar = !modalNodes.length && (compressed?.foldedSummaries || []).some(f => f.region === 'sidebar')
  if (!modalNodes.length && (frame?.truncated || compressed?.stats?.foldedCount > 0) && !blockedKeys.has('scroll|down|main')) {
    actions.push({
      op: 'scroll', action: 'scroll', direction: 'down', deltaY: 540, region: 'main', name: 'scroll down',
      label: uniqueLabel(seen, '[main] scroll down for more content'),
      actionKey: 'scroll|down|main',
    })
  }
  if (hasFoldedSidebar && !blockedKeys.has('scroll|down|sidebar')) {
    actions.push({
      op: 'scroll', action: 'scroll', direction: 'down', deltaY: 420, region: 'sidebar', name: 'scroll sidebar',
      label: uniqueLabel(seen, '[sidebar] scroll sidebar list'),
      actionKey: 'scroll|down|sidebar',
    })
  }
  if (frame?.busy && !blockedKeys.has('wait|busy')) {
    actions.push({
      op: 'wait', action: 'wait', region: 'main', name: 'wait for loading',
      label: uniqueLabel(seen, '[wait] page still loading'),
      actionKey: 'wait|busy',
    })
  }
  if (!modalNodes.length && canGoBack && !blockedKeys.has('back')) {
    actions.push({
      op: 'back', action: 'back', region: 'nav', name: 'back',
      label: uniqueLabel(seen, '[nav] go back'),
      actionKey: 'back',
    })
  }

  // 3. Explicit handoff/abstention options (neutral wording; completion is verified separately).
  // Only offer [NEEDS_USER] on credential-gated login screens missing credentials (captcha/human
  // takeover and allowWrite=false controls are enforced deterministically).
  if (isLoginContext(frame) && !extractedInputs.username && !extractedInputs.password) {
    actions.push({
      op: 'needs_user', action: 'needs_user',
      label: uniqueLabel(seen, '[NEEDS_USER] Login credentials are missing; ask human to sign in'),
    })
  }
  actions.push({
    op: 'defer', action: 'stuck',
    label: uniqueLabel(seen, '[STUCK] No matching control on this page; stop'),
  })

  return actions
}

// Strict confidence & schema check: prefer clean abstention over mis-clicking.
export function evaluateDecision(picked, limits = defaults) {
  const action = picked?.action
  if (!action || typeof action !== 'object' || !action.op) {
    return { ok: false, status: 'needs_agent', reason: '本地决策返回了无效动作结构。' }
  }
  if (action.op === 'done') return { ok: true, terminal: true, status: 'done', reason: '页面已满足完成条件。' }
  if (action.op === 'needs_user') return { ok: true, terminal: true, status: 'needs_user', reason: '当前步骤需要人工协助或凭据。' }
  if (action.op === 'defer' || action.op === 'stuck') {
    return { ok: true, terminal: true, status: 'stuck', reason: '当前页面未找到目标控件，已停止以避免误点。' }
  }
  const conf = Number.isFinite(picked.confidence) ? picked.confidence : 1
  const dProb = Number.isFinite(picked.deferProb) ? picked.deferProb : 0
  if (conf < limits.minDecisionConfidence || (dProb > 0 && conf - dProb < limits.minDeferMargin)) {
    return {
      ok: false,
      status: 'stuck',
      reason: '目标控件匹配置信度过低（' + Math.round(conf * 100) + '%），已拒识并交还主智能体。',
    }
  }
  return { ok: true, terminal: false, action }
}

// Detect stagnant action loops or A->B->A oscillation.
export function detectLoop(trace, repeatLimit = defaults.loopRepeatLimit) {
  if (!Array.isArray(trace) || trace.length < repeatLimit) return { looped: false }
  const tail = trace.slice(-repeatLimit)
  const allNoChange = tail.every(step => step.pageChanged === false)
  if (allNoChange) {
    const firstKey = tail[0].action + '|' + (tail[0].target || tail[0].ref || '') + '|' + (tail[0].region || '')
    const sameAction = tail.every(step =>
      (step.action + '|' + (step.target || step.ref || '') + '|' + (step.region || '')) === firstKey,
    )
    if (sameAction) {
      return { looped: true, reason: '连续 ' + repeatLimit + ' 次执行相同操作「' + (tail[0].target || tail[0].action) + '」但页面无变化，已触发反死循环早停。' }
    }
  }
  if (trace.length >= repeatLimit + 1 && trace.slice(-(repeatLimit + 1)).every(step => step.pageChanged === false)) {
    return { looped: true, reason: '连续 ' + (repeatLimit + 1) + ' 步操作均未引起页面变化，已触发早停。' }
  }
  return { looped: false }
}
