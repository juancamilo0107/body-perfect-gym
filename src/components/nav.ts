import type { IconName } from './Icon'
import type { Role } from '../lib/roles'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  roles: Role[]
  /** Solo se muestra si la carga inicial está activa */
  needsInitialLoad?: boolean
  /** Muestra el número de solicitudes pendientes */
  showPending?: boolean
}

const ALL: Role[] = ['owner', 'admin', 'reception', 'trainer']
const MANAGERS: Role[] = ['owner', 'admin']
const TRAINER: Role[] = ['trainer']

// Las opciones de las siguientes fases se agregan aquí a medida que se construyen.
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: 'home', roles: ALL },
  { to: '/usuarios', label: 'Usuarios', icon: 'users', roles: ALL },
  { to: '/vencimientos', label: 'Vencimientos', icon: 'calendar', roles: ALL },
  { to: '/vender', label: 'Vender', icon: 'cart', roles: ALL },
  { to: '/caja', label: 'Caja', icon: 'cash', roles: ALL },
  { to: '/historial', label: 'Historial', icon: 'history', roles: ALL },
  { to: '/productos', label: 'Productos', icon: 'box', roles: ALL },
  { to: '/reloj', label: 'Reloj', icon: 'clock', roles: ALL },
  { to: '/mis-turnos', label: 'Mis turnos', icon: 'chart', roles: TRAINER },
  { to: '/entrenadores', label: 'Entrenadores', icon: 'dumbbell', roles: MANAGERS },
  { to: '/gastos', label: 'Gastos', icon: 'wallet', roles: MANAGERS },
  { to: '/reportes', label: 'Reportes', icon: 'report', roles: MANAGERS },
  { to: '/planes', label: 'Planes', icon: 'tag', roles: ALL },
  { to: '/autorizaciones', label: 'Autorizaciones', icon: 'shield', roles: MANAGERS, showPending: true },
  { to: '/promociones', label: 'Promociones', icon: 'percent', roles: MANAGERS },
  { to: '/rifa', label: 'Rifa', icon: 'ticket', roles: MANAGERS },
  { to: '/importar', label: 'Importar', icon: 'upload', roles: MANAGERS },
  { to: '/carga-inicial', label: 'Carga inicial', icon: 'receipt', roles: MANAGERS, needsInitialLoad: true },
  { to: '/personal', label: 'Personal', icon: 'userCog', roles: MANAGERS },
  { to: '/configuracion', label: 'Configuración', icon: 'settings', roles: MANAGERS },
  { to: '/mi-cuenta', label: 'Mi cuenta', icon: 'key', roles: ALL },
]
