import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useAuth, type Profile } from '../auth/AuthContext'
import { Icon } from '../components/Icon'
import { Badge, Card, Field, Modal, Notice, PageHeader, Spinner } from '../components/ui'
import { ROLE_LABEL, type Role } from '../lib/roles'
import { callFunction, supabase } from '../lib/supabase'

type Editing = { kind: 'create' } | { kind: 'edit'; user: Profile } | { kind: 'password'; user: Profile } | null

export function Users() {
  const { profile } = useAuth()
  const [users, setUsers] = useState<Profile[] | null>(null)
  const [editing, setEditing] = useState<Editing>(null)
  const [showInactive, setShowInactive] = useState(false)

  const load = useCallback(async () => {
    const { data } = await supabase
      .from('profiles')
      .select('id, username, full_name, role, active, must_change_password')
      .order('full_name')
    setUsers((data ?? []) as Profile[])
  }, [])

  useEffect(() => {
    load()
  }, [load])

  if (!profile) return null
  const isOwner = profile.role === 'owner'
  const canManage = (u: Profile) => u.role !== 'owner' && (isOwner || u.role === 'reception' || u.role === 'trainer')
  const assignable: Role[] = isOwner ? ['admin', 'reception', 'trainer'] : ['reception', 'trainer']

  const active = users?.filter((u) => u.active) ?? []
  const inactive = users?.filter((u) => !u.active) ?? []

  function row(u: Profile) {
    return (
      <li key={u.id} className="flex flex-wrap items-center gap-3 py-3">
        <div className="min-w-0 flex-1">
          <p className="font-semibold">{u.full_name}</p>
          <p className="text-sm text-muted">@{u.username}</p>
        </div>
        <Badge tone={u.role === 'owner' ? 'violet' : u.role === 'admin' ? 'cyan' : 'muted'}>{ROLE_LABEL[u.role]}</Badge>
        {!u.active && <Badge tone="danger">Desactivado</Badge>}
        {u.active && u.must_change_password && <Badge tone="warn">Contraseña temporal</Badge>}
        {(canManage(u) || (u.id === profile!.id && isOwner)) && (
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={() => setEditing({ kind: 'edit', user: u })}>
              <Icon name="edit" className="size-4" /> Editar
            </button>
            {canManage(u) && u.active && (
              <button type="button" className="btn-ghost" onClick={() => setEditing({ kind: 'password', user: u })}>
                <Icon name="key" className="size-4" /> Contraseña
              </button>
            )}
          </div>
        )}
      </li>
    )
  }

  return (
    <>
      <PageHeader
        title="Usuarios"
        subtitle="Cada persona del equipo entra con su propio usuario."
        actions={
          <button type="button" className="btn-primary" onClick={() => setEditing({ kind: 'create' })}>
            <Icon name="plus" /> Nuevo usuario
          </button>
        }
      />
      <Card>
        {users === null ? (
          <Spinner />
        ) : (
          <ul className="divide-y divide-line">{active.map(row)}</ul>
        )}
      </Card>

      {inactive.length > 0 && (
        <div className="mt-5">
          <button type="button" className="btn-ghost" onClick={() => setShowInactive((v) => !v)}>
            {showInactive ? 'Ocultar' : 'Ver'} desactivados ({inactive.length})
          </button>
          {showInactive && (
            <Card className="mt-3">
              <ul className="divide-y divide-line">{inactive.map(row)}</ul>
            </Card>
          )}
        </div>
      )}

      <Modal title="Nuevo usuario" open={editing?.kind === 'create'} onClose={() => setEditing(null)}>
        <CreateUserForm roles={assignable} onDone={() => { setEditing(null); load() }} />
      </Modal>
      {editing?.kind === 'edit' && (
        <Modal title="Editar usuario" open onClose={() => setEditing(null)}>
          <EditUserForm user={editing.user} roles={assignable} selfId={profile.id} onDone={() => { setEditing(null); load() }} />
        </Modal>
      )}
      {editing?.kind === 'password' && (
        <Modal title="Asignar contraseña" open onClose={() => setEditing(null)}>
          <PasswordForm user={editing.user} onDone={() => { setEditing(null); load() }} />
        </Modal>
      )}
    </>
  )
}

function CreateUserForm({ roles, onDone }: { roles: Role[]; onDone: () => void }) {
  const [fullName, setFullName] = useState('')
  const [username, setUsername] = useState('')
  const [role, setRole] = useState<Role>(roles.includes('reception') ? 'reception' : roles[0])
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await callFunction('admin-users', { action: 'create', full_name: fullName, username, role, password })
      onDone()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Nombre completo">
        <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
      </Field>
      <Field label="Usuario" hint="Minúsculas, números, punto o guion. Ej.: laura.r">
        <input
          className="input"
          value={username}
          onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s/g, ''))}
          autoCapitalize="none"
          autoCorrect="off"
          pattern="[a-z0-9._\-]{3,30}"
          required
        />
      </Field>
      <Field label="Rol">
        <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => (
            <option key={r} value={r}>{ROLE_LABEL[r]}</option>
          ))}
        </select>
      </Field>
      <Field label="Contraseña temporal" hint="Mínimo 8 caracteres. La persona la cambia al entrar por primera vez.">
        <input className="input" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
      </Field>
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Creando…' : 'Crear usuario'}</button>
    </form>
  )
}

function EditUserForm({ user, roles, selfId, onDone }: { user: Profile; roles: Role[]; selfId: string; onDone: () => void }) {
  const [fullName, setFullName] = useState(user.full_name)
  const [role, setRole] = useState<Role>(user.role)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const isOwnerTarget = user.role === 'owner'

  async function save(extra: Record<string, unknown> = {}) {
    setError('')
    setBusy(true)
    try {
      const body: Record<string, unknown> = { action: 'update', id: user.id, ...extra }
      if (!('active' in extra)) {
        body.full_name = fullName
        if (!isOwnerTarget) body.role = role
      }
      await callFunction('admin-users', body)
      onDone()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
      className="space-y-4"
    >
      <p className="text-sm text-muted">Usuario: @{user.username}</p>
      <Field label="Nombre completo">
        <input className="input" value={fullName} onChange={(e) => setFullName(e.target.value)} required />
      </Field>
      {!isOwnerTarget && (
        <Field label="Rol">
          <select className="input" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            {roles.map((r) => (
              <option key={r} value={r}>{ROLE_LABEL[r]}</option>
            ))}
          </select>
        </Field>
      )}
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn-primary w-full" disabled={busy}>Guardar cambios</button>
      {!isOwnerTarget && user.id !== selfId && (
        user.active ? (
          <button
            type="button"
            className="btn-danger w-full"
            disabled={busy}
            onClick={() => {
              if (confirm(`¿Desactivar a ${user.full_name}? Ya no podrá entrar al sistema. Su historial se conserva.`)) save({ active: false })
            }}
          >
            Desactivar usuario
          </button>
        ) : (
          <button type="button" className="btn-ghost w-full" disabled={busy} onClick={() => save({ active: true })}>
            Volver a activar
          </button>
        )
      )}
    </form>
  )
}

function PasswordForm({ user, onDone }: { user: Profile; onDone: () => void }) {
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await callFunction('admin-users', { action: 'set_password', id: user.id, password })
      onDone()
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <p className="text-sm text-muted">
        Nueva contraseña temporal para <strong className="text-ink">{user.full_name}</strong>. Deberá cambiarla al entrar.
      </p>
      <Field label="Contraseña temporal" hint="Mínimo 8 caracteres.">
        <input className="input" value={password} onChange={(e) => setPassword(e.target.value)} minLength={8} required />
      </Field>
      {error && <Notice kind="error">{error}</Notice>}
      <button className="btn-primary w-full" disabled={busy}>{busy ? 'Guardando…' : 'Asignar contraseña'}</button>
    </form>
  )
}
