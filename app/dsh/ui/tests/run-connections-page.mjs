import assert from 'node:assert/strict'
import { connectionPage as dshConnectionPage } from '../connections-page.js'
import { connectionPageParts as desktopConnectionPageParts } from '../../../desktop/pages/connections-page.js'
import { ROUTES } from '../../../../core/contracts/spec.js'

const models = dshConnectionPage({ kind: 'models' })
assert.equal(models.includes('快捷接入'), true)
assert.equal(models.includes('data-model="deepseek"'), true)
assert.equal(models.includes('OpenAI 兼容'), true)
assert.equal(models.includes('拉取模型'), true)
assert.equal(models.includes('当前对话模型'), true)
assert.equal(models.includes('data-toggle-key'), true)
assert.equal(models.includes(ROUTES.models), true)

const mcp = dshConnectionPage({ kind: 'mcp' })
assert.equal(mcp.includes('data-auth="google-gmail"'), true)
assert.equal(mcp.includes('data-disconnect="google-gmail"'), true)
assert.equal(mcp.includes('>连接</button>'), true)
assert.equal(mcp.includes('>断开</button>'), true)
assert.equal(mcp.includes('data-toggle-mcp'), true)
assert.equal(mcp.includes('gmailmcp.googleapis.com'), true)

const desktopModels = desktopConnectionPageParts({ kind: 'models', back: '/page' })
assert.equal(desktopModels.title, '模型厂商')
assert.equal(desktopModels.mainHtml.includes('data-model="deepseek"'), true)
assert.equal(desktopModels.barHtml.includes(ROUTES.modelsPage), true)

console.log('connections-page: 3/3 passed')
