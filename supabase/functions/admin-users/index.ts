// Gestión de usuarios del personal: crear, editar, activar/desactivar y cambiar contraseñas.
// Usa la llave secreta solo aquí, en el servidor. Verifica el rol de quien llama.
import { createClient } from 'npm:@supabase/supabase-js@2'

const LOGIN_DOMAIN = 'usuarios.bodyperfect.invalid'
const ROLES = ['owner', 'admin', 'reception', 'trainer'] as const
type Role = (typeof ROLES)[number]

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function reply(status: number, body: Record<string, unknown>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors, 'Content-Type': 'application/json' },
  })
}
const fail = (message: string, status = 400) => reply(status, { error: message })

const USERNAME_RE = /^[a-z0-9._-]{3,30}$/

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  if (req.method !== 'POST') return fail('Método no permitido', 405)

  const url = Deno.env.get('SUPABASE_URL')!
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } })

  // Quién llama
  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '')
  const { data: userData, error: userError } = await admin.auth.getUser(token)
  if (userError || !userData.user) return fail('Sesión no válida', 401)
  const callerId = userData.user.id

  const { data: caller } = await admin
    .from('profiles')
    .select('id, role, active')
    .eq('id', callerId)
    .maybeSingle()
  if (!caller || !caller.active) return fail('Usuario sin permisos', 403)
  const callerRole = caller.role as Role
  if (callerRole !== 'owner' && callerRole !== 'admin') return fail('Solo el Dueño o un Administrador pueden gestionar usuarios', 403)

  let body: Record<string, unknown>
  try {
    body = await req.json()
  } catch {
    return fail('Solicitud no válida')
  }
  const action = String(body.action ?? '')

  // Qué roles puede gestionar quien llama
  // El Administrador tiene los mismos permisos que el Dueño, menos tocar al Dueño
  const canManageRole = (role: Role) => role !== 'owner'

  const validPassword = (p: unknown): p is string => typeof p === 'string' && p.length >= 8 && p.length <= 72

  async function loadTarget(id: unknown) {
    if (typeof id !== 'string') return null
    const { data } = await admin.from('profiles').select('id, role, active, username').eq('id', id).maybeSingle()
    return data as { id: string; role: Role; active: boolean; username: string } | null
  }

  if (action === 'create') {
    const username = String(body.username ?? '').trim().toLowerCase()
    const fullName = String(body.full_name ?? '').trim()
    const role = String(body.role ?? '') as Role
    if (!USERNAME_RE.test(username)) return fail('El usuario debe tener de 3 a 30 caracteres: letras minúsculas, números, punto, guion o guion bajo')
    if (fullName.length < 2 || fullName.length > 100) return fail('Escribe el nombre completo')
    if (!ROLES.includes(role)) return fail('Rol no válido')
    if (!canManageRole(role)) return fail('No tienes permiso para crear usuarios con ese rol', 403)
    if (!validPassword(body.password)) return fail('La contraseña debe tener entre 8 y 72 caracteres')

    const { data: exists } = await admin.from('profiles').select('id').eq('username', username).maybeSingle()
    if (exists) return fail('Ese usuario ya existe')

    const { data: created, error } = await admin.auth.admin.createUser({
      email: `${username}@${LOGIN_DOMAIN}`,
      password: body.password,
      email_confirm: true,
      user_metadata: { username, full_name: fullName },
    })
    if (error || !created.user) return fail('No se pudo crear el usuario: ' + (error?.message ?? ''))

    const { error: profileError } = await admin.from('profiles').insert({
      id: created.user.id,
      username,
      full_name: fullName,
      role,
      must_change_password: true,
    })
    if (profileError) {
      await admin.auth.admin.deleteUser(created.user.id)
      return fail('No se pudo crear el perfil: ' + profileError.message)
    }
    return reply(200, { ok: true, id: created.user.id })
  }

  if (action === 'update') {
    const target = await loadTarget(body.id)
    if (!target) return fail('Usuario no encontrado', 404)
    if (target.role === 'owner') {
      // El Dueño solo puede cambiar su propio nombre
      if (callerRole !== 'owner') return fail('No puedes modificar al Dueño', 403)
      if (body.role !== undefined && body.role !== 'owner') return fail('El rol del Dueño no se puede cambiar', 403)
      if (body.active === false) return fail('El Dueño no se puede desactivar', 403)
    } else if (!canManageRole(target.role)) {
      return fail('No tienes permiso para modificar este usuario', 403)
    }

    const changes: Record<string, unknown> = {}
    if (body.full_name !== undefined) {
      const fullName = String(body.full_name).trim()
      if (fullName.length < 2 || fullName.length > 100) return fail('Escribe el nombre completo')
      changes.full_name = fullName
    }
    if (body.role !== undefined && target.role !== 'owner') {
      const role = String(body.role) as Role
      if (!ROLES.includes(role) || !canManageRole(role)) return fail('No tienes permiso para asignar ese rol', 403)
      changes.role = role
    }
    if (body.active !== undefined && target.role !== 'owner') {
      if (target.id === callerId) return fail('No puedes desactivarte a ti mismo', 403)
      changes.active = Boolean(body.active)
    }
    if (Object.keys(changes).length === 0) return fail('No hay cambios')

    if (changes.active !== undefined && changes.active !== target.active) {
      // Desactivado: se bloquea en Auth para que no pueda volver a entrar
      const { error } = await admin.auth.admin.updateUserById(target.id, {
        ban_duration: changes.active ? 'none' : '876000h',
      })
      if (error) return fail('No se pudo cambiar el estado: ' + error.message)
    }
    const { error } = await admin.from('profiles').update(changes).eq('id', target.id)
    if (error) return fail('No se pudo guardar: ' + error.message)
    return reply(200, { ok: true })
  }

  if (action === 'set_password') {
    const target = await loadTarget(body.id)
    if (!target) return fail('Usuario no encontrado', 404)
    if (target.id === callerId) return fail('Cambia tu propia contraseña desde "Mi cuenta"')
    if (!canManageRole(target.role)) return fail('No tienes permiso para cambiar esta contraseña', 403)
    if (!validPassword(body.password)) return fail('La contraseña debe tener entre 8 y 72 caracteres')
    const { error } = await admin.auth.admin.updateUserById(target.id, { password: body.password })
    if (error) return fail('No se pudo cambiar la contraseña: ' + error.message)
    await admin.from('profiles').update({ must_change_password: true }).eq('id', target.id)
    return reply(200, { ok: true })
  }

  if (action === 'set_recovery_email') {
    // Solo el Dueño, para sí mismo: su correo real queda como correo de acceso y de recuperación
    if (callerRole !== 'owner') return fail('Solo el Dueño puede registrar un correo de recuperación', 403)
    const email = String(body.email ?? '').trim().toLowerCase()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail('Correo no válido')
    const { error } = await admin.auth.admin.updateUserById(callerId, { email, email_confirm: true })
    if (error) return fail('No se pudo guardar el correo: ' + error.message)
    return reply(200, { ok: true })
  }

  return fail('Acción no válida')
})
