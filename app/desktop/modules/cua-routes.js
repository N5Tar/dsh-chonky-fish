import { ROUTES } from '../../../core/contracts/spec.js'

// The work document can send only one of these operations through WebKit.
// The native host supplies the local port and scope.
export const cuaRoutes = {
  read: ['GET', ROUTES.cua],
  save: ['PUT', ROUTES.cua],
  doctor: ['POST', ROUTES.cuaDoctor],
  grant: ['POST', ROUTES.cuaGrant],
  tools: ['POST', ROUTES.cuaTools],
}
