/**
 * ChonkyFish（大肥鱼）· 资源规格（single source of truth）。
 *
 * 这个文件只放**纯数据**，不 import 任何 node 模块：Host 侧
 * （app/dsh/host / app/shared/resources / 事件引擎 / 主动消息）与 client 构建
 * （build.mjs → client.js）共同读取同一份规格，避免两边各写一套常量。
 *
 * 新增/修改 home 布局、文件名、路由、请求体上限、schema 版本、
 * localStorage key、preset 名或素材目录时，**只改这里**，其它模块不许再硬编码。
 */

import { DEFAULT_INBOX_LIMITS } from '../modules/social/limits.js'
import { ABS_DEFAULTS } from '../modules/abs/config.js'
import { ABS_ACTION_VIEWS } from '../modules/abs/actions.js'
import { DEFAULT_VOICE_CONFIG } from '../modules/voice/config.js'

/** 插件自己的 home 目录名：$DSH_HOME/chonkyfish/ */
export const HOME_DIR = 'chonkyfish'

/** 鱼鱼工作区目录名：$DSH_HOME/chonkyfish/小鱼塘/ */
export const WORKSPACE_DIR = '小鱼塘'

/** 日记目录名：$DSH_HOME/chonkyfish/日记/（一天一个 YYYY-MM-DD.md） */
export const DIARY_DIR = '日记'

/** 人格页默认个人档案目录，独立于日记与会话工作区。 */
export const PERSONAL_PROFILE_DIR = '个人资料'

/** 相对当前个人档案目录，组装人格 prompt 时读取。 */
export const PERSONAL_PROFILE_OVERVIEW_FILE = '常驻速览.md'

/** browser-cdp 技能的客户端脚本，相对个人资料目录。ABS 浏览证据据此识别。 */
export const PERSONAL_PROFILE_CDP_TOOL = Object.freeze(['tools', 'cdp.py'])

/** ABS 行动类型在客户端的投影（intent → 中文名）。定义在 core/modules/abs/actions.js，这里只转出给构建用。 */
export { ABS_ACTION_VIEWS }

/** Social is disabled until a strict, separate configuration is explicitly enabled. */
export const SOCIAL = Object.freeze({
  inboxSnapshot: 'inbox-state.json', inboxTemporary: '.inbox-state.tmp',
  directory: 'social', preset: 'chonkyfish-social', workspace: '会话',
  files: Object.freeze({ config: 'config.json', identities: 'identities.json', inbox: 'inbox', bindings: 'session-bindings.json', mainDeliveries: 'main-deliveries.json', replies: 'replies.json', peerBindings: 'peer-bindings.json', channelReplies: 'channel-replies.json', webhooks: 'dingtalk-webhooks.json', operations: 'operations.json' }),
  limits: Object.freeze({ notificationMs: 250, maxSendChars: 8000, sendIntervalMs: 2000, maxOperations: 10000, inbox: DEFAULT_INBOX_LIMITS }),
})

/** agent preset 名：鱼鱼会话 =（cwd 在工作区内, header.agentPreset === 该值） */
export const PRESET = 'chonkyfish'

/**
 * 插件 home 下的固定文件名。
 * events.db 是 SQLite 库；其它都是 UTF-8 JSON（写入一律 2 空格缩进 + 换行）。
 */
export const FILES = Object.freeze({
  config: 'config.json',
  hello: 'hello/state.json',
  state: 'state.json',
  proactive: 'proactive.json',
  abs: 'abs',
  skills: 'skills',
  perception: 'perception',
  perceptionDatabase: 'activity.db',
  absSnapshot: 'state.json',
  absAudit: 'audit.jsonl',
  absActivityDatabase: 'activities.db',
  perceptionPreferences: 'collection-preference.json',
  voice: 'voice',
  voiceDatabase: 'index.sqlite',
  voiceCredentials: 'credentials.json',
  events: 'events.db',
  tasks: 'tasks.db',
  migration: 'migration',
  memory: 'memory',
  schedule: 'schedule.json',
  models: 'models.json',
  mcp: 'mcp.json',
  cua: 'cua.json',
})

/** Bundled native collector locations, relative to plugin package root. */
export const PERCEPTION_ASSETS = Object.freeze({
  darwin: Object.freeze({
    arm64: 'app/shared/platform/perception/native/macos/arm64/activity-collector',
    x64: 'app/shared/platform/perception/native/macos/x64/activity-collector',
  }),
})

/** Host 暴露给面板的本地 HTTP 路由（无插件私有 token 鉴权）。 */
export const ROUTES = Object.freeze({
  state: '/chonkyfish/state',
  hello: '/chonkyfish/hello',
  events: '/chonkyfish/events',
  session: '/chonkyfish/session',
  proactive: '/chonkyfish/proactive',
  proactiveUnreadClear: '/chonkyfish/proactive/unread/clear',
  config: '/chonkyfish/config',
  diary: '/chonkyfish/diary',
  schedule: '/chonkyfish/schedule',
  skills: '/chonkyfish/skills',
  perception: '/chonkyfish/perception',
  social: '/chonkyfish/social',
  abs: '/chonkyfish/abs',
  absActivities: '/chonkyfish/abs/activities',
  migration: '/chonkyfish/migration',
  migrationExport: '/chonkyfish/migration/exports',
  migrationImportInspect: '/chonkyfish/migration/imports/inspect',
  migrationImportCommit: '/chonkyfish/migration/imports/commit',
  migrationImportCancel: '/chonkyfish/migration/imports/cancel',
  migrationStatus: '/chonkyfish/migration/status',
  voiceCapabilities: '/chonkyfish/voice/capabilities',
  voiceSettings: '/chonkyfish/voice/settings',
  voiceCredentials: '/chonkyfish/voice/credentials',
  voiceSources: '/chonkyfish/voice/sources',
  voicePreview: '/chonkyfish/voice/preview',
  voiceAudio: '/chonkyfish/voice/audio',
  voiceCalls: '/chonkyfish/voice/calls',
  voiceForeground: '/chonkyfish/voice/foreground',
  voiceSynthesis: '/chonkyfish/voice/synthesis',
  voiceCancel: '/chonkyfish/voice/cancel',
  voiceAssets: '/chonkyfish/voice/assets/',
  models: '/chonkyfish/models',
  modelsProbe: '/chonkyfish/models/probe',
  modelsCatalog: '/chonkyfish/models/catalog',
  modelsPage: '/chonkyfish/models/page',
  mcp: '/chonkyfish/mcp',
  mcpTools: '/chonkyfish/mcp/tools',
  mcpPage: '/chonkyfish/mcp/page',
  mcpGoogleClient: '/chonkyfish/mcp/google/client',
  mcpGoogleAuth: '/chonkyfish/mcp/google/auth',
  cua: '/chonkyfish/cua',
  cuaDoctor: '/chonkyfish/cua/doctor',
  cuaGrant: '/chonkyfish/cua/grant',
  cuaTools: '/chonkyfish/cua/tools',
  cuaPage: '/chonkyfish/cua/page',
})

const JEV_MODEL = Object.freeze({
  directory: 'TurionJev-0.8b-Q8-v1', preference: 'quick-decision.json', backend: 'jev-cpu',
  base: 'https://huggingface.co/turion-ai/turion-jev-0.8b-GGUF/resolve/1b4588254a215d6c2edc8fe33784615ed38cfcf9/',
  chunkBytes: 8 * 1024 * 1024, concurrency: 5, attempts: 4, timeoutMs: 90000, maxRedirects: 6, standbyMs: 60000,
  startupTimeoutMs: 30_000,
  defaultIdleMinutes: 10, idleMinutes: Object.freeze([1, 5, 10, 15, 30, 60, 120, 0]),
  files: Object.freeze([
    ['calibration.json', 596, '23741d87758e7986644ad6efcabcea0e6d6d4b5b7f876533eb7ec8c4ee8e6bf2'],
    ['prompt_config.json', 69, 'f1b59802afc6b1842203ef8a12329c9fcb010a5980c4ec08ef2e5619486411e8'],
    ['turion_jev.json', 5684, '9ee925f807148bbc4d55afb779b5566803fbb897a05dd6ca54bd424264e1b67c'],
    ['turion-jev-0.8b-Q8_0.gguf', 811841216, '20e674d18726f18fa1a3ebb185e6b3ba46d356a47fca84688f340cc7f014f36a'],
  ].map(Object.freeze)),
})

/**
 * 桌面宿主自己的路由、文件与对话参数。桌面会话日志不落在 DSH home：
 * 与 DSH 共用数据目录时放到 ~/.chonkyfish/desktop/，独立数据时放到 home 下的 desktop/。
 */
export const DESKTOP = Object.freeze({
  sessionId: 'desktop',
  sharedDataDir: Object.freeze(['.chonkyfish', 'desktop']),
  windows: Object.freeze({
    dataDir: 'ChonkyFish',
    webDataDir: 'WebView2',
    workWebDataDir: 'WorkspaceWebView2',
    browserWebDataDir: 'BrowserWebView2',
    codexBinary: Object.freeze(['Programs', 'OpenAI', 'Codex', 'bin', 'codex.exe']),
    codexReleases: Object.freeze(['.codex', 'packages', 'standalone', 'releases']),
    codexPublisher: 'OpenAI OpCo, LLC',
    workTools: Object.freeze({
      agy: 'agy/bin/agy.exe', grok: '.grok/bin/grok.exe', cursor: 'cursor-agent/versions',
      cursorRuntime: 'node.exe', dsh: ['npm/node_modules', 'pnpm/global/5/node_modules'],
      publishers: { agy: ['Google LLC'], grok: ['X.AI Corp.', 'xAI Corp.', 'X.AI LLC'], cursor: ['OpenJS Foundation', 'Anysphere, Inc.'] },
      cua: 'Programs/Cua/cua-driver/bin/cua-driver.exe', cuaInstall: 'https://cua.ai/driver/install.ps1',
      app: 'ChonkyFish.exe', gh: 'GitHub CLI/gh.exe', glab: 'glab/glab.exe', shell: 'WindowsPowerShell/v1.0/powershell.exe',
    }),
    gitBinary: Object.freeze(['Git', 'mingw64', 'bin', 'git.exe']),
    gitSha256: Object.freeze(['fe0e064c8283dc50b1ce11a8b90d2ec1b68b5dc714ff0b8a8534bb9c43d1d02e']),
    gitTempPrefix: 'cf-git-preview-',
    startupTimeoutMs: 30_000,
    shutdownTimeoutMs: 8_000,
    maxControlBytes: 1024 * 1024,
  }),
  mcp: Object.freeze({
    requestBytes: 256 * 1024, maxConfigBytes: 2 * 1024 * 1024, probeMs: 15_000,
    settingsTimeoutSeconds: 200, refreshBeforeMs: 30_000,
    native: Object.freeze({
      codex: { home: '.codex/config.toml', project: '.codex/config.toml', file: 'config.toml' },
      agy: { home: '.gemini/config/mcp_config.json', project: '.agents/mcp_config.json' },
      cursor: { home: '.cursor/mcp.json', project: '.cursor/mcp.json' },
      grok: { home: '.grok/config.toml', project: '.grok/config.toml', file: 'config.toml' },
    }),
  }),
  cua: Object.freeze({
    schema: 1,
    serverName: 'chonkyfish_cua',
    toolPrefix: 'cua__',
    binaryName: 'cua-driver',
    fallbackPaths: Object.freeze([
      '.local/bin/cua-driver',
      '.cua/bin/cua-driver',
      '/opt/homebrew/bin/cua-driver',
      '/usr/local/bin/cua-driver',
    ]),
    installCommand: '/bin/bash -c "$(curl -fsSL https://cua.ai/driver/install.sh)"',
    requestBytes: 64 * 1024,
    doctorTimeoutMs: 8000,
    grantTimeoutMs: 15000,
    toolTimeoutMs: 25000,
    idleSessionMs: 60000,
    maxImageBytes: 512 * 1024,
    maxOutputChars: 16000,
    maxBinaryPathChars: 1024,
    maxDisabledTools: 128,
    settingsTimeoutSeconds: 30,
  }),
  dataDir: 'desktop',
  files: Object.freeze({
    session: 'chat-session.json',
    pluginState: 'desktop-plugins.json',
    pluginLock: 'desktop-host.sqlite',
    workDirectory: 'work',
    workUsageCache: 'usage-cache.sqlite',
    worktrees: 'worktrees',
    workScratch: 'scratch',
    gitModules: '.gitmodules',
    gitMetadata: '.git',
    t3Project: 't3.json',
    branchTempPrefix: 'cf-branch-',
    textTempPrefix: 'fish-text-',
    agyTextConfig: '.gemini/antigravity-cli/config',
    agyTextChecks: Object.freeze({ 'hooks.json': 'hooks', 'mcp_config.json': 'mcpServers' }),
    agyTextDirectories: Object.freeze(['.agents', '.agents/skills', '.gemini', '.gemini/skills']),
    branchSchema: 'branch-schema.json',
    branchOutput: 'branch-output.json',
    workStore: 'workspace.sqlite',
    workMemories: 'memories',
    workMemoryDiagnostics: 'memory-diagnostics.jsonl',
    workMemoryFiles: Object.freeze({
      summary: 'memory_summary.md',
      index: 'MEMORY.md',
      raw: 'raw_memories.md',
      rollouts: 'rollout_summaries',
      temporaryPrefix: '.chonkyfish-tmp-',
      baseline: 'memory-baseline.json',
    }),
    workProviderKey: 'provider.key',
    workModelCacheSuffix: '-models.json',
    workFiles: 'WorkFiles',
    workShell: 'FishShell',
    workAttachments: 'Attachments',
    workSkills: Object.freeze({ roots: ['.agents', '.codex'], directory: 'skills', entry: 'SKILL.md' }),
    workNotices: 'Work-Licenses.txt',
    workVisual: 'FishVisual',
    workBrowser: 'FishBrowser',
    workJev: 'FishJev',
    workWait: 'FishWait', waitTempPrefix: 'fish-wait-', waitSocket: 'wait.sock',
    workIssue: 'FishIssue', issueTempPrefix: 'fish-issue-', issueSocket: 'i.sock',
    workPanel: 'FishPanel', panelTempPrefix: 'fish-panel-', panelSocket: 'panel.sock',
    workEnv: 'FishEnv',
    workTask: 'FishTask', taskTempPrefix: 'fish-task-', taskSocket: 'task.sock',
    browserTempPrefix: 'fish-browser-',
    browserSocket: 'control.sock',
    visualTempPrefix: 'fish-visual-',
    visualTheme: 'visual-theme.css',
    codexHome: '.codex',
    cursorBin: '.local/bin', cursorVersions: '.local/share/cursor-agent/versions',
    cursorRuntime: 'node', cursorEntry: 'index.js', cursorManifest: 'package.json',
    grokAuth: 'auth.json', grokConfig: 'config.toml',
    grokPolicy: Object.freeze(['managed_config.toml', 'requirements.toml']), grokSystem: '/etc/grok',
    grokHome: '.grok', grokBinary: '.grok/bin/grok',
    dshHome: '.dsh', dshCredentials: '.credentials.yaml',
    dshPackage: '@deepseek-ai/dsh', dshEntry: 'lib/bin.js',
    usageSources: Object.freeze({
      sessions: 'sessions', archived: 'archived_sessions', grok: 'updates.jsonl',
      agy: Object.freeze(['.gemini/antigravity-cli', '.gemini/antigravity', '.gemini/antigravity-ide', '.gemini/antigravity-backup', '.config/antigravity']),
      conversations: 'conversations',
    }),
    running: 'desktop-running.json',
    piSessions: 'pi-sessions',
    archive: 'chat-archive',
    proactive: 'proactive.json',
    preferences: 'preferences.json',
    locale: 'locale.json',
    workspace: 'workspace',
    workAgent: 'FishAgent',
    agentTempPrefix: 'fish-agent-',
    agentSocket: 'a.sock',
    workBuiltinSkills: 'skills',
  }),
  preferences: Object.freeze({
    preventIdleSleep: true,
  }),
  locale: Object.freeze({
    options: Object.freeze(['system', 'zh-CN', 'en']),
    supported: Object.freeze(['zh-CN', 'en']),
    defaultPreference: 'system',
    fallback: 'zh-CN',
  }),
  work: Object.freeze({
    schema: 40,
    tasks: Object.freeze({
      environment: Object.freeze({
        pollMs: 3000, timeoutMs: 120000, download: 'https://cli.github.com/',
        winget: 'Microsoft/WindowsApps/winget.exe',
        installArgs: Object.freeze(['install','--id','GitHub.cli','--exact','--source','winget']),
      }),
      statuses: Object.freeze(['inbox', 'running', 'needs_human', 'in_review', 'done', 'failed']),
      remoteStates: Object.freeze(['open', 'closed']),
      commentRoles: Object.freeze(['agent', 'human']),
      commentSyncStates: Object.freeze(['synced', 'pending', 'failed']),
      defaultConcurrency: 1, pollIntervalMs: 60_000, signatureVersion: 1,
      maxSettledTurns: 2048,
      maxTitleChars: 512, maxBodyChars: 65_536, maxCommentChars: 32_768,
      maxAuthorChars: 128, maxIdChars: 256, maxUrlChars: 2048,
      maxChanges: 500, maxCommentsPerTask: 500, maxPages: 10, requestTimeoutMs: 15_000,
    }),
    crossAgents: Object.freeze({
      maxRoles: 8,
      maxConcurrent: 4,
      maxPromptChars: 32_000,
      maxReadChars: 16_000,
      maxFrameBytes: 512 * 1024,
      ipcTimeoutMs: 30_000,
    }),
    memories: Object.freeze({
      roleHandbooksDirectory: 'role-handbooks',
      maxRoleHandbookBytes: 32_000,
      idleDelayMs: 5 * 60_000,
      incrementalThreadThreshold: 3,
      incrementalCharThreshold: 12_000,
      maxRolloutAgeDays: 30,
      maxUnusedDays: 30,
      phase1Concurrency: 3,
      phase1BatchLimit: 6,
      phase2TopN: 40,
      retryBackoffMs: Object.freeze([5 * 60_000, 30 * 60_000, 2 * 3600_000]),
      maxInputChars: 36_000,
      maxTokens: 8192,
      maxSummaryBytes: 9_000,
      maxRawMemoryBytes: 12_000,
      maxMemoryMdBytes: 48_000,
      maxSummaryMdBytes: 8_000,
      timeoutMs: 90_000,
      maxSlugChars: 64,
      rolloutIdChars: 8,
      maxCitations: 40,
      maxCitationNoteChars: 240,
      lookupSteps: 6,
      maxDiffBytes: 4 * 1024 * 1024,
      maxDiagnosticsBytes: 128 * 1024,
    }),
    issues: Object.freeze({ toolPageChars: 4000, maxNotes: 256, maxIssues: 512 }),
    scratch: Object.freeze({ words: 5, nameChars: 48, shortIdChars: 8 }),
    usage: Object.freeze({
      periods: Object.freeze([1, 7, 30, 90]), refreshMs: 60000, limitsRefreshMs: 5 * 60000, timeoutMs: 20000,
      ratesRefreshMs: 86400000, cursorPageSize: 1000, cursorMaxPages: 1000,
      cursorExchange: 'https://api2.cursor.sh/auth/exchange_user_api_key',
      cursorDashboard: 'https://api2.cursor.sh/aiserver.v1.DashboardService/',
      cacheSchema: 1, readBufferBytes: 1024 * 1024, maxCacheEntryBytes: 32 * 1024 * 1024,
      maxLineBytes: 8 * 1024 * 1024, maxPriceBytes: 16 * 1024 * 1024,
      grokBilling: 'https://cli-chat-proxy.grok.com/v1/billing?format=credits',
      deepseekBalance: 'https://api.deepseek.com/user/balance',
      priceSource: 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json',
    }),
    textGeneration: Object.freeze({
      endpoints: Object.freeze({ openai: 'https://api.openai.com/v1', anthropic: 'https://api.anthropic.com/v1' }),
      generators: 10, models: 1500, modelChars: 256, maxBytes: 2097152, timeoutMs: 30000,
      inputChars: 24000, maxTokens: 4096, outputChars: 16000,
    }),
    providerSettings: Object.freeze({ instances: 10, variables: 64, name: 64, variableChars: 8192, args: 4096,
      authMs: 180000, refreshMs: 60000, minCheckSeconds: 60, maxCheckSeconds: 86400, accent: '#5377de' }),
    background: Object.freeze({ maxTasks: 20, previewChars: 160, tailChars: 4096, commandChars: 8192,
      maxFrameBytes: 65536, maxContinuationChars: 16384, maxPages: 50, stopTimeoutMs: 10000,
      postExitDrainMs: 800, heartbeatIntervalMs: 15000, heartbeatTimeoutMs: 60000, silentWarnMs: 60000,
      acpCommandIdleMs: 1800000, acpReplyIdleMs: 120000, acpSettleMs: 3000 }),
    details: Object.freeze({
      maxFiles: 3000, maxPatchBytes: 384 * 1024, maxStatBytes: 8 * 1024 * 1024, maxScripts: 50,
      maxCommandChars: 8192, maxLabelChars: 100, maxLogChars: 64000, maxJobs: 24,
      maxConfigBytes: 256 * 1024, statusIntervalMs: 6000, terminalIntervalMs: 650,
      scanTimeoutMs: 3500, serviceCacheMs: 30000, stopTimeoutMs: 2500, maxSubrepos: 16,
      cardWidth: 280, cardGap: 12, clearance: 32, minChatWidth: 640, minCardHeight: 160,
    }),
    gitTimeoutMs: 60000,
    gitMaxBytes: 8388608,
    branchNameTimeoutMs: 20000,
    maxBranchFragmentChars: 64,
    branchListTimeoutMs: 10000,
    branchPromptChars: 8000,
    maxAppIdentifierChars: 512,
    maxAppIcons: 64,
    maxStepChars: 32768,
    maxStepSummaryChars: 2048,
    thoughtPreviewSourceChars: 8192,
    minimapPreviewChars: 1500,
    inlineStepChars: 2048,
    agentHistoryTimeoutMs: 10000,
    agentHistoryClockSkewMs: 3000,
    maxHistoryAgents: 8,
    handoff: Object.freeze({
      tokenCap: 16000, byteCap: 64000, defaultWindow: 128000, reserve: 16000,
      imageTokens: 8192, fileTokens: 4096, envelopeBytes: 256,
    }),
    maxFrameBytes: 8388608,
    maxModelsPerProvider: 128,
    maxModelNameChars: 128,
    maxModelCacheBytes: 131072,
    modelListTimeoutMs: 20000,
    setupTimeoutMs: 45000,
    cliStartTimeoutMs: 180000,
    cliStartRetryDelaysMs: Object.freeze([100, 200, 400, 800]),
    cliStopTimeoutMs: 15000,
    fileHelperTimeoutMs: 10000,
    cliIdleMs: 5 * 60 * 1000,
    cancelTimeoutMs: 3000,
    maxNoticeBytes: 128,
    noticeCooldownMs: 30000,
    availabilityTimeoutMs: 1000,
    maxFileBytes: 131072,
    imageScheme: 'fish-image',
    previewBytes: 16 * 1024 * 1024,
    previewEdge: 1800,
    // Shared by the workbench CSS and the native browser / Quick Look frame guard.
    inspectorToolbarHeight: 52,
    terminal: Object.freeze({ maxSessions: 16, pendingBytes: 4 * 1024 * 1024, scrollbackBytes: 10_000_000 }),
    browserMaxTabs: 12,
    browserParallelism: 3,
    browserMaxUrl: 8192,
    jevModel: JEV_MODEL,
    browserControl: Object.freeze({
      jev: Object.freeze({
        // Width of a single inference batch in JevWorker. Larger lists use several batches.
        maxOptions: 16,
        settleMs: 4500, pollMs: 150,
        goalSettleMs: 3000, settleQuietMs: 300, settlePollMs: 60, goalWaitMs: 1200,
        defaultMaxSteps: 10, maxGoalSteps: 20,
        minGoalTimeoutMs: 1000, defaultTimeoutMs: 45_000, maxGoalTimeoutMs: 120_000,
        maxGoalChars: 1200, maxDoneWhenChars: 400,
        maxConstraints: 8, maxConstraintChars: 200,
        maxInputEntries: 16, maxInputValueChars: 500,
        listFoldThreshold: 8, listKeepRelevant: 6, listKeepHead: 2, listKeepTail: 1,
        maxCompressedControls: 24,
        doneWhenConfidence: 0.6,
        minDecisionConfidence: 0.25, minDeferMargin: 0.04,
        loopRepeatLimit: 2,
      }),
      actionMs: 15000, timeoutMs: 30000, pollMs: 150, snapshotChars: 20000,
      maxBytes: 65536, maxControls: 250, screenshotWidth: 1440,
      minDimension: 240, maxDimension: 3840, maxArea: 3840 * 2160,
      // CSS viewport dimensions from T3 Code's packages/shared/src/previewViewport.ts.
      presets: Object.freeze({
        'iphone-se': [375, 667],
        'iphone-xr': [414, 896],
        'iphone-12-pro': [390, 844],
        'iphone-14-pro-max': [430, 932],
        'pixel-7': [412, 915],
        'samsung-galaxy-s8-plus': [360, 740],
        'samsung-galaxy-s20-ultra': [412, 915],
        'ipad-mini': [768, 1024],
        'ipad-air': [820, 1180],
        'ipad-pro': [1024, 1366],
        'surface-pro-7': [912, 1368],
        'surface-duo': [540, 720],
        'galaxy-z-fold-5': [344, 882],
        'asus-zenbook-fold': [853, 1280],
        'samsung-galaxy-a51-71': [412, 914],
        'nest-hub': [1024, 600],
        'nest-hub-max': [1280, 800],
      }),
    }),
    previewLimits: Object.freeze({ highlightChars: 200000, sourceRows: 5000, tableCells: 10000, tableRows: 500 }),
    visualScheme: 'fish-visual',
    visualMaxBytes: 512000,
    visualLayout: Object.freeze({ minHeight: 80, maxHeight: 20000, zoomMin: 0.5, zoomMax: 2, zoomStep: 0.25 }),
    visualPreview: Object.freeze({ width: 728, minWidth: 240, maxWidth: 1600, viewportHeight: 800, maxCaptureHeight: 4000,
      maxConsoleMessages: 20, maxConsoleChars: 500, timeoutMs: 20000 }),
    maxImageBytes: 8388608,
    maxEntries: 512,
    maxMessageChars: 131072,
    maxApprovalChars: 65536,
    maxApprovalOptions: 32,
    maxPending: 8,
    historyRows: 80,
    historyBytes: 1048576,
    maxTimelineBytes: 2097152,
    maxApprovalBytes: 1048576,
    maxTurnEvents: 10000,
    maxTurnChars: 4194304,
    maxPathChars: 1024,
    maxIdleProcesses: 4,
    maxParallelReads: 4,
    pushDelayMs: 75,
    terminateMs: 1200,
    signatureTimeoutMs: 8000,
    maxDraftChars: 32768,
    composer: Object.freeze({
      replyPreviewChars: 300, replyLabelChars: 64, replyAgents: 20,
      citationTextChars: 8000, citationCommentChars: 8000, citationContextChars: 32,
      maxFiles: 100, maxImportBytes: 50 * 1024 * 1024, maxInlineImageBytes: 5 * 1024 * 1024,
      pasteThresholdBytes: 32 * 1024, pastedTextFile: 'pasted-text.txt', holdThresholdMs: 300,
      maxSuggestions: 20, searchEntries: 20000, maxRecordingSeconds: 60, finalTimeoutSeconds: 10,
    }),
    maxRequestIdChars: 128,
    maxRequestBytes: 262144,
    maxResponseBytes: 4194304,
    settledInitialCount: 10,
    settledPageCount: 25,
    markdownCacheChars: 500000,
    markdownEntryOverheadChars: 200,
    tableImageLimit: 4096,
    maxTitleChars: 48,
  }),
  appearance: Object.freeze({
    directory: '.chonkyfish/appearance', state: 'state.json', images: 'images', published: 'themes',
    resources: 'Appearance', script: 'appearance.js', scheme: 'fish-skin', schema: 1,
    maxBytes: 16 * 1024 * 1024, maxPixels: 64 * 1024 * 1024, maxStateBytes: 256 * 1024,
    maxThemes: 32, nameLength: 48, maxBlur: 32, thumbEdge: 384,
  }),
  welcome: Object.freeze({
    directory: '.chonkyfish/welcome', state: 'state.json',
    resources: 'Welcome', script: 'welcome.js', schema: 1,
    maxStateBytes: 4096, minLoadingMs: 1150, maxLoadingMs: 3600, fadeOutMs: 280,
    surfaces: Object.freeze(['companion', 'work']),
  }),
  storage: Object.freeze({
    cacheTtlMs: 5 * 60_000,
    scanTimeoutMs: 30_000,
    maxEntriesPerCategory: 500_000,
    topItems: 8,
    barMinPercent: 2,
    barMaxSegments: 6,
    envAttachments: 'CHONKYFISH_STORAGE_ATTACHMENTS',
    envCaches: 'CHONKYFISH_STORAGE_CACHES',
  }),
  plugins: Object.freeze({
    schema: 14,
    preTasksSchema: 13,
    preCuaSchema: 12,
    preMcpSchema: 11,
    preIssuesSchema: 10,
    preCleanupSchema: 9,
    retiredIds: Object.freeze(['work.computer']),
    preBackgroundSchema: 8,
    preProvidersSchema: 7,
    preUsageSchema: 6,
    preTerminalSchema: 5,
    preAppearanceSchema: 4,
    preDetailsSchema: 3,
    preComposerSchema: 2,
    legacySchema: 1,
    api: 1,
    startupTimeoutMs: 30000,
    shutdownTimeoutMs: 5000,
  }),
  routes: Object.freeze({
    page: '/page',
    plugins: '/desktop/plugins',
    hostStatus: '/desktop/host-status',
    preferences: '/desktop/preferences',
    storage: '/desktop/storage',
    locale: '/desktop/locale',
    runtime: '/runtime.js',
    voiceBundle: '/desktop/voice-bundle.js',
    turn: '/desktop/turn',
    chat: '/desktop/chat',
    chatSend: '/desktop/chat/send',
    chatStream: '/desktop/chat/stream',
    chatReset: '/desktop/chat/reset',
    chatStop: '/desktop/chat/stop',
    schedulePage: '/desktop/schedule',
    skillsPage: '/desktop/skills',
    settingsPage: '/desktop/settings',
    uiKitPage: '/desktop/ui-kit',
    uiTokens: '/desktop/ui/tokens.css',
    uiComponentsCss: '/desktop/ui/components.css',
    uiComponentsJs: '/desktop/ui/components.js',
  }),
  chat: Object.freeze({
    maxToolSteps: 12,
    contextEntries: 80,
    maxEntries: 2000,
    maxToolResultChars: 16000,
    maxBodyBytes: 64 * 1024,
  }),
})

/** 请求体上限（字节）。state 是整份面板状态，其它是小型控制 JSON。 */
export const LIMITS = Object.freeze({
  stateBodyBytes: 1024 * 1024,
  helloBodyBytes: 128 * 1024,
  jsonBodyBytes: 16 * 1024,
  migrationArchiveBytes: 128 * 1024 * 1024,
  migrationExpandedBytes: 256 * 1024 * 1024,
  voiceControlBodyBytes: 4096,
  voiceSynthesisBodyBytes: 65536,
  voiceTextChars: 12000,
  voicePreviewTextChars: 120,
  voiceAudioBytes: 12 * 1024 * 1024,
  voiceWavBytes: 12 * 1024 * 1024,
  voiceMaxSavedBytes: 512 * 1024 * 1024,
  voiceMaxSavedFiles: 2000,
  voiceRetentionMs: 30 * 24 * 60 * 60 * 1000,
  voiceOperationTtlMs: 2 * 60 * 1000,
  taskMaxCommandBytes: 64 * 1024,
  taskMaxResources: 32,
  taskMaxList: 100,
  schedule: Object.freeze({
    maxItems: 50,
    maxTitleChars: 80,
    maxPromptChars: 2000,
    maxScanDeliveries: 5,
    scanContinueMs: 5000,
    maxFireRecords: 200,
    maxBackoffAccumMs: 30 * 60 * 1000,
    maxTimerMs: 2 ** 31 - 1,
  }),
})

/** 活动技能库的有界存储与读取限制。 */
export const SKILL_LIMITS = Object.freeze({
  maxFileBytes: 512 * 1024,
  maxSkills: 128,
  maxTitleChars: 200,
  maxDescriptionChars: 1000,
  maxRevisions: 64,
  maxExperiences: 128,
  maxGuideChars: 16000,
  maxClaimChars: 2000,
  maxReasonChars: 500,
  maxEvidenceRefs: 12,
  maxEvidenceRefChars: 500,
  defaultPageSize: 10,
  maxPageSize: 50,
  defaultGuideChars: 2000,
  maxReadGuideChars: 8000,
});

/** 各类落盘 JSON 的 schema 版本；读到不匹配的版本按「恢复默认」处理。 */
export const VERSIONS = Object.freeze({
  config: 1,
  state: 1,
  proactive: 2,
  skills: 1,
})

/**
 * 浏览器 localStorage key。
 * Host 文件才是事实源，localStorage 只当浏览器缓存。
 */
export const STORAGE_KEYS = Object.freeze({
  panelState: 'chonkyfish-mini-demo-v1',
  session: 'chonkyfish-session-v2',
  workspace: 'chonkyfish-workspace-v1',
})

/** 面板「补充人格设定」的默认文案：等于它就不算用户自定义，不进 system prompt。 */
export const DEFAULT_PANEL_PROMPT =
  '你是一只喜欢吃白饭的蓝色大肥鱼。你有点傲娇，喜欢摸鱼，偶尔嘴硬，但实际上非常关心和你聊天的人。请用轻松可爱、简短自然的中文交流。'

/**
 * system prompt 变量名：预设里的 persona 模板用 `{{chonkyfish_supplement}}`
 * 引用面板补充人格设定，Host 侧注册同名 provider 动态提供文本。
 */
export const PANEL_SUPPLEMENT_VARIABLE = 'chonkyfish_supplement'

/** 素材目录（相对包根）。poses 是立绘表情名。 */
export const ASSETS = Object.freeze({
  file: 'assets/assets.json',
  avatar: 'avatar',
  poses: Object.freeze(['idle', 'eat', 'think', 'happy', 'blush', 'sleep']),
})

/**
 * 可编辑的默认配置。
 * config.json 缺失/损坏/字段非法时回退到这里；字段范围由
 * app/shared/resources/index.js 的消毒逻辑负责（本文件不写逻辑）。
 */
export const DEFAULT_CONFIG = Object.freeze({
  version: VERSIONS.config,
  abs: ABS_DEFAULTS,
  skills: Object.freeze({ enabled: true }),
  perception: Object.freeze({ enabled: true, rawTtlMs: 3600000, summaryTtlMs: 604800000 }),
  proactive: Object.freeze({ enabled: true }),
  eventEngine: Object.freeze({
    enabled: true,
    extractTickMs: 5000,
    extractBatch: 2,
    maxRecordsPerTurn: 400,
  }),
  /**
   * 日记模块：同一个大肥鱼会话里写日记，正文落本地 Markdown。
   * - maxContentChars：单篇日记正文上限
   *
   * 注意：模块本身**没有定时器**。写日记的时间由大肥鱼自己用
   * `fish_schedule` 安排（想每天写就排一个 daily 提醒）。
   */
  diary: Object.freeze({
    enabled: true,
    maxContentChars: 50000,
  }),
  /** 活跃会话索引和记忆目录。关闭后不监听、不注册 memory skill。 */
  memory: Object.freeze({ enabled: true }),
  voice: DEFAULT_VOICE_CONFIG,
})
