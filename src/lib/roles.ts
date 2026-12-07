export type Role = 'owner' | 'admin' | 'reception' | 'trainer'

export const ROLE_LABEL: Record<Role, string> = {
  owner: 'Dueño',
  admin: 'Administrador',
  reception: 'Recepción',
  trainer: 'Entrenador',
}

export const isManager = (role: Role | undefined) => role === 'owner' || role === 'admin'

/** Dominio interno de los correos ficticios de acceso (nunca recibe correos). */
export const LOGIN_DOMAIN = 'usuarios.bodyperfect.invalid'

/** "dueno" → dueno@usuarios.bodyperfect.invalid; si ya es un correo, se deja igual. */
export function loginEmail(userOrEmail: string): string {
  const v = userOrEmail.trim().toLowerCase()
  return v.includes('@') ? v : `${v}@${LOGIN_DOMAIN}`
}
