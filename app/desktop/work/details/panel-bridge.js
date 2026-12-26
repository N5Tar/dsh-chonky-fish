import { DESKTOP } from '../../../../core/contracts/spec.js'
import { turnToolBridge } from '../turn-tool-bridge.js'
import { WorkError } from '../database.js'
import { panelCommands } from './panel-tool.js'

export function panelBridge(tool) {
  const { files } = DESKTOP
  const denied = '面板不可用，请检查会话详情插件和当前轮次。'
  return turnToolBridge(tool, {
    filename: files.workPanel, prefix: files.panelTempPrefix, socketName: files.panelSocket,
    variable: 'CHONKYFISH_PANEL', commands: new Set(panelCommands), denied,
    safeError: error => error instanceof WorkError ? error.message : denied,
  })
}
