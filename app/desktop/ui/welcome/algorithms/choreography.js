/**
 * 桌面启动欢迎与加载幕算法（纯函数，不直接碰 DOM / 存储 / 平台桥）。
 */

const VALID_SURFACES = new Set(['companion', 'work'])
const VALID_MODES = new Set(['first', 'loading', 'handoff'])

export function normalizeSurface(value, fallback = 'companion') {
  return VALID_SURFACES.has(value) ? value : fallback
}

export function normalizeLocale(value) {
  return typeof value === 'string' && /^en(?:-|$)/i.test(value.trim()) ? 'en' : 'zh-CN'
}

export function readLaunchState(raw, spec) {
  const schema = spec?.schema ?? 1
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.schema !== schema) {
    return { schema, completed: false, surface: 'companion' }
  }
  return {
    schema,
    completed: raw.completed === true,
    surface: normalizeSurface(raw.surface, 'companion'),
  }
}

export function resolveWelcomePlan(snapshot, spec, { reducedMotion = false } = {}) {
  if (!snapshot || typeof snapshot !== 'object' || snapshot.active !== true) {
    return { show: false }
  }
  const mode = VALID_MODES.has(snapshot.mode) ? snapshot.mode : 'loading'
  const surface = normalizeSurface(snapshot.surface, 'companion')
  const workAvailable = snapshot.workAvailable !== false
  const locale = normalizeLocale(snapshot.locale)
  const minLoadingMs = reducedMotion ? 140 : (mode === 'handoff' ? 320 : (spec?.minLoadingMs ?? 1150))
  const maxLoadingMs = spec?.maxLoadingMs ?? 3600
  const fadeOutMs = reducedMotion ? 120 : (spec?.fadeOutMs ?? 280)

  return {
    show: true,
    mode,
    surface,
    workAvailable,
    locale,
    reducedMotion: Boolean(reducedMotion),
    timings: reducedMotion
      ? { act2AtMs: 0, bubbleAtMs: 0, act3AtMs: 0, settleAtMs: 120, minLoadingMs, maxLoadingMs, fadeOutMs }
      : { act2AtMs: 220, bubbleAtMs: 420, act3AtMs: 620, settleAtMs: 1520, minLoadingMs, maxLoadingMs, fadeOutMs },
  }
}

export function welcomeCopy(locale, mode, surface, workAvailable = true) {
  const en = normalizeLocale(locale) === 'en'
  if (mode === 'first') {
    return en ? {
      eyebrow: 'CHONKYFISH DESKTOP',
      bubble: 'Hi, nice to meet you ✦',
      title: 'Little Pond is ready — where to first?',
      subtitle: 'Quiet desktop companionship on one side, multi-agent workbench on the other.',
      skip: 'Skip intro ↵',
      companionTitle: 'Little Pond Companion',
      companionDesc: 'Desktop pet, diary & gentle check-ins',
      workTitle: 'Workbench',
      workDesc: workAvailable ? 'Multi-agent coding, browser & review' : 'Workbench plugin is currently disabled',
      switchingWork: 'Opening Workbench…',
      boops: ['Bloop ✦', 'Smooth sailing today!', 'Water feels great~', 'I am right here ✦'],
    } : {
      eyebrow: 'CHONKYFISH DESKTOP',
      bubble: '嗨，初次见面 ✦',
      title: '小鱼塘已就绪，今天先去哪边？',
      subtitle: '一边是安静陪伴你的桌宠日常，一边是随叫随到的多智能体工作台。',
      skip: '跳过开场 ↵',
      companionTitle: '小鱼塘陪伴',
      companionDesc: '桌宠日常、日记与轻声搭话',
      workTitle: '独立工作台',
      workDesc: workAvailable ? '多智能体编码、浏览器与审阅' : '工作台插件当前已停用',
      switchingWork: '正在打开独立工作台…',
      boops: ['噗噜 ✦', '今天也顺顺利利！', '小鱼塘水温刚好～', '我在听呢 ✦'],
    }
  }

  const isWork = surface === 'work'
  if (en) {
    return {
      eyebrow: isWork ? 'CHONKYFISH WORKBENCH' : 'CHONKYFISH DESKTOP',
      bubble: mode === 'handoff' ? 'Heading over ✦' : 'Welcome back ✦',
      title: isWork ? 'Preparing Workbench…' : 'Waking up Little Pond…',
      subtitle: isWork
        ? 'Restoring projects, conversations, and local tools.'
        : 'Restoring your companion space and local services.',
      skip: 'Enter now ↵',
      statusText: isWork ? 'Loading workspace…' : 'Loading panel…',
      boops: ['Bloop ✦', 'Almost ready!'],
    }
  }
  return {
    eyebrow: isWork ? 'CHONKYFISH WORKBENCH' : 'CHONKYFISH DESKTOP',
    bubble: mode === 'handoff' ? '出发去工作台 ✦' : '欢迎回来 ✦',
    title: isWork ? '正在准备独立工作台…' : '正在唤醒小鱼塘…',
    subtitle: isWork
      ? '正在恢复项目记录、会话上下文与本地工具通道。'
      : '正在连接陪伴空间与本地状态。',
    skip: '直接进入 ↵',
    statusText: isWork ? '正在载入工作台…' : '正在载入面板…',
    boops: ['噗噜 ✦', '马上就好啦～'],
  }
}

export function isHostPageReady(doc, surface) {
  if (!doc || !doc.body) return false
  if (surface === 'work') {
    const ids = ['composer', 'start', 'feedback', 'tasksPage', 'issuePage', 'review']
    for (const id of ids) {
      const el = doc.getElementById(id)
      if (el && el.hidden === false) return true
    }
    const messages = doc.getElementById('messages')
    if (messages && messages.hidden === false) return true
    return false
  }
  if (doc.readyState !== 'complete') return false
  if (doc.getElementById('chat-input') || doc.querySelector('.home-card, .plugin-row, .cf-hello, .cf-page, .doors')) {
    return true
  }
  const text = doc.body.textContent || ''
  if (text.includes('正在读取首次状态')) return false
  return doc.body.children.length > 0
}

export function createRipple(x, y, maxR, duration, born, alpha = 0.28) {
  return { x, y, r: 10, maxR, duration, born, alpha }
}

export function createBubbleBatch(cx, cy, count, born, random = Math.random) {
  const list = []
  for (let i = 0; i < count; i++) {
    const angle = (Math.PI * 2 * i) / Math.max(1, count) + (random() - 0.5) * 0.5
    const dist = 26 + random() * 44
    list.push({
      x: cx + Math.cos(angle) * dist,
      y: cy + 12 + Math.sin(angle) * 16,
      vy: -(0.34 + random() * 0.52),
      vx: (random() - 0.5) * 0.24,
      size: 2.2 + random() * 3.6,
      born,
      life: 1350 + random() * 1050,
      sparkle: i % 3 === 0,
    })
  }
  return list
}

export function stepPondState(ripples, particles, now) {
  const nextRipples = []
  for (const rp of ripples) {
    const t = Math.max(0, (now - rp.born) / rp.duration)
    if (t >= 1) continue
    const ease = 1 - Math.pow(1 - t, 3)
    const rx = rp.r + (rp.maxR - rp.r) * ease
    nextRipples.push({
      ...rp,
      rx,
      ry: rx * 0.34,
      currentAlpha: rp.alpha * (1 - t),
      lineWidth: 1.4 * (1 - t * 0.5),
    })
  }

  const nextParticles = []
  for (const p of particles) {
    const t = Math.max(0, (now - p.born) / p.life)
    if (t >= 1) continue
    const fade = t < 0.2 ? t / 0.2 : 1 - (t - 0.2) / 0.8
    nextParticles.push({
      ...p,
      x: p.x + p.vx + Math.sin(now * 0.003 + p.born) * 0.12,
      y: p.y + p.vy,
      fade,
    })
  }

  return { ripples: nextRipples, particles: nextParticles }
}
