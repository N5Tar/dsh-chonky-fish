import { ROUTES } from '../../../core/contracts/spec.js'

// The work document can send only one of these operations through its native bridge.
// The native host supplies the local port and scope.
export const mcpRoutes = {
  read: ['GET', ROUTES.mcp], change: ['POST', ROUTES.mcp], tools: ['POST', ROUTES.mcpTools],
  google: ['PUT', ROUTES.mcpGoogleClient], login: ['POST', ROUTES.mcpGoogleAuth], logout: ['DELETE', ROUTES.mcpGoogleAuth],
}

export function workMcpRoutes(routes = mcpRoutes) {
  return Object.fromEntries(Object.entries(routes).map(
    ([action, [method, path]]) => [action, [method, path + '?scope=work']]))
}
