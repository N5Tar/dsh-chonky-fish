import { DESKTOP } from '../../../core/contracts/spec.js'
import { reject } from './database.js'

const limits = DESKTOP.work.textGeneration

export function generatorEndpoint(kind, value) {
  if (Object.hasOwn(limits.endpoints, kind)) return limits.endpoints[kind]
  if (kind !== 'compatible' || typeof value !== 'string' || value.length > DESKTOP.work.maxPathChars || !URL.canParse(value)) {
    reject('请填写完整的 API 地址。')
  }
  const url = new URL(value)
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  if (url.username || url.password || url.search || url.hash ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    reject('请使用 HTTPS 或本机地址，地址中不能包含凭据、查询参数或锚点。')
  }
  return url.href.replace(/\/+$/, '')
}

export function generatorApi({ kind, endpoint, key }, signal) {
  const anthropic = kind === 'anthropic'
  async function request(path, body) {
    const headers = { 'Content-Type': 'application/json' }
    if (anthropic) Object.assign(headers, { 'x-api-key': key, 'anthropic-version': '2023-06-01' })
    else if (key) headers.Authorization = 'Bearer ' + key
    const response = await fetch(endpoint + path, { signal, redirect: 'error', headers,
      ...(body && { method: 'POST', body: JSON.stringify(body) }) })
    if (!response.ok) {
      await response.body?.cancel()
      reject('生成器请求失败（HTTP ' + response.status + '），请检查地址、密钥和模型。')
    }
    const chunks = []
    let bytes = 0
    for await (const chunk of response.body) {
      if ((bytes += chunk.length) > limits.maxBytes) reject('生成器响应过大。')
      chunks.push(chunk)
    }
    const text = Buffer.concat(chunks).toString('utf8')
    // Never surface a reflected credential, even in an advertised model id.
    return JSON.parse(text)
  }
  return {
    async models() {
      const data = (await request('/models')).data
      if (!Array.isArray(data)) reject('未获取到模型列表。')
      const ids = data.map(item => item?.id).filter(id => typeof id === 'string' && id.length > 0 &&
        id.length <= limits.modelChars && !/[\s\x00-\x1f\x7f]/.test(id) && !id.includes(key || '\0'))
      const models = [...new Set(ids)].sort().slice(0, limits.models)
      if (!models.length) reject('此生成器没有可用模型。')
      return models
    },
    async generate(model, prompt, maxTokens = limits.maxTokens) {
      const data = await request(anthropic ? '/messages' : '/chat/completions', {
        model, messages: [{ role: 'user', content: prompt }], ...(anthropic && { max_tokens: maxTokens }),
      })
      const choice = data.choices?.[0]
      if (data.stop_reason === 'max_tokens' || choice?.finish_reason === 'length') reject('生成结果被截断。')
      const value = anthropic ? data.content?.filter(block => block.type === 'text').map(block => block.text).join('') :
        choice?.message?.content
      if (typeof value !== 'string' || !value.trim() || (key && value.includes(key))) reject('生成器未返回有效文本。')
      return value
    },
  }
}
