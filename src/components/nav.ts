import type { IconName } from './Icon'
import type { Role } from '../lib/roles'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  roles: Role[]
  /** Solo se muestra si la carga inicial está activa */
  needsInitialLoad?: boolean
}

const ALL: Role[] = ['owner', 'admin', 'reception', 'trainer']
const MANAGERS: Role[] = ['owner', 'admin']

// Las opciones de las siguientes fases se agregan aquí a medida que se construyen.
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: 'home', roles: ALL },
  { to: '/socios', label: 'Socios', icon: 'users', roles: ALL },
  { to: '/vencimientos', label: 'Vencimientos', icon: 'calendar', roles: ALL },
  { to: '/vender', label: 'Vender', icon: 'cart', roles: ALL },
  { to: '/planes', label: 'Planes', icon: 'tag', roles: ALL },
  { to: '/carga-inicial', label: 'Carga inicial', icon: 'receipt', roles: MANAGERS, needsInitialLoad: true },
  { to: '/usuarios', label: 'Usuarios', icon: 'userCog', roles: MANAGERS },
  { to: '/configuracion', label: 'Configuración', icon: 'settings', roles: MANAGERS },
  { to: '/mi-cuenta', label: 'Mi cuenta', icon: 'key', roles: ALL },
]
