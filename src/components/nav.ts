import type { IconName } from './Icon'
import type { Role } from '../lib/roles'

export interface NavItem {
  to: string
  label: string
  icon: IconName
  roles: Role[]
}

const ALL: Role[] = ['owner', 'admin', 'reception', 'trainer']
const MANAGERS: Role[] = ['owner', 'admin']

// Las opciones de las siguientes fases se agregan aquí a medida que se construyen.
export const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Inicio', icon: 'home', roles: ALL },
  { to: '/usuarios', label: 'Usuarios', icon: 'userCog', roles: MANAGERS },
  { to: '/configuracion', label: 'Configuración', icon: 'settings', roles: MANAGERS },
  { to: '/mi-cuenta', label: 'Mi cuenta', icon: 'key', roles: ALL },
]
