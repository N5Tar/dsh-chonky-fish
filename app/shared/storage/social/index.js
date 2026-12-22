import { readJson, writeJson } from './json.js'
import { openInbox } from './inbox.js'
import { createSocialDriverFactory } from '../../channels/social/index.js'
import { createConfigStore as bindConfigStore } from '../../../../core/modules/social/config.js'
import { createIdentityStore as bindIdentityStore } from '../../../../core/modules/social/identity-store.js'
import { createDingTalkRouteStore as bindDingTalkRouteStore } from '../../../../core/modules/social/dingtalk-routes.js'
import { createChannelReply as bindChannelReply } from '../../../../core/modules/social/channel-reply.js'
import { createPeerBindings as bindPeerBindings } from '../../../../core/modules/social/peer-bindings.js'
import { createReplyOutbox as bindReplyOutbox } from '../../../../core/modules/social/reply-outbox.js'
import { createSocialService as bindSocialService } from '../../../../core/modules/social/service.js'
import { createInboxStore as bindInboxStore } from '../../../../core/modules/social/inbox-store.js'

function files(syncDirectory = async () => {}) {
  return {
    readJson,
    writeJson: (file, data) => writeJson(file, data, { syncDirectory }),
    openInbox: directory => openInbox(directory, syncDirectory),
  }
}

export const createConfigStore = (file, { syncDirectory, ...options } = {}) =>
  bindConfigStore(file, { ...options, storage: files(syncDirectory) })
export const createIdentityStore = (file, { syncDirectory, ...options } = {}) =>
  bindIdentityStore(file, { ...options, storage: files(syncDirectory) })
export const createDingTalkRouteStore = (file, { syncDirectory, ...options } = {}) =>
  bindDingTalkRouteStore(file, { ...options, storage: files(syncDirectory) })
export const createChannelReply = ({ syncDirectory, ...options } = {}) =>
  bindChannelReply({ ...options, storage: files(syncDirectory) })
export const createPeerBindings = ({ syncDirectory, ...options } = {}) =>
  bindPeerBindings({ ...options, storage: files(syncDirectory) })
export const createReplyOutbox = ({ syncDirectory, ...options } = {}) =>
  bindReplyOutbox({ ...options, storage: files(syncDirectory) })
export const createSocialService = ({ syncDirectory, driverFactory = createSocialDriverFactory(), ...options } = {}) =>
  bindSocialService({ ...options, driverFactory, storage: files(syncDirectory) })
export const createInboxStore = ({ syncDirectory, ...options } = {}) =>
  bindInboxStore({ ...options, storage: files(syncDirectory) })
