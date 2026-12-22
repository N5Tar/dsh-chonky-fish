import { createDingTalkDriver } from './dingtalk.js'
import { createOneBotDriver } from './onebot.js'

export { createDingTalkDriver, DINGTALK_ROBOT_TOPIC, normalizeDingTalkEvent } from './dingtalk.js'
export { createOneBotDriver, normalizeEvent } from './onebot.js'

export function createSocialDriverFactory() {
  return (config, { token, clientSecret, protocol, routeStore } = {}) =>
    protocol === 'dingtalk-stream'
      ? createDingTalkDriver(config, { clientSecret, routeStore })
      : createOneBotDriver(config, { token })
}
