import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { EffectsToggle } from '../components/fx'
import { Card, Field, Notice, PageHeader } from '../components/ui'
import { LOGIN_DOMAIN, ROLE_LABEL } from '../lib/roles'
import { callFunction, supabase } from '../lib/supabase'

export function Account() {
  const { profile, session, signOut } = useAuth()
  if (!profile || !session) return null
  const email = session.user.email ?? ''
  const hasRealEmail = !email.endsWith('@' + LOGIN_DOMAIN)

  return (
    <>
      <PageHeader
        title="Mi cuenta"
        subtitle={`${profile.full_name} · ${ROLE_LABEL[profile.role]}`}
        actions={<button type="button" className="btn-ghost" onClick={signOut}>Cerrar sesión</button>}
      />
      <div className="grid gap-5 md:grid-cols-2">
        <ChangePassword loginEmail={email} />
        {profile.role === 'owner' && <RecoveryEmail current={hasRealEmail ? email : ''} />}
        <EffectsToggle />
      </div>
    </>
  )
}

function ChangePassword({ loginEmail }: { loginEmail: string }) {
  const [current, setCurrent] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setMsg(null)
    if (password.length < 8) return setMsg({ kind: 'error', text: 'La contraseña debe tener al menos 8 caracteres.' })
    if (password !== confirm) return setMsg({ kind: 'error', text: 'Las contraseñas no coinciden.' })
    setBusy(true)
    const check = await supabase.auth.signInWithPassword({ email: loginEmail, password: current })
    if (check.error) {
      setBusy(false)
      return setMsg({ kind: 'error', text: 'La contraseña actual no es correcta.' })
    }
    const { error } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (error) return setMsg({ kind: 'error', text: 'No se pudo cambiar la contraseña.' })
    setCurrent('')
    setPassword('')
    setConfirm('')
    setMsg({ kind: 'ok', text: 'Contraseña actualizada.' })
  }

  return (
    <Card>
      <h2 className="mb-4 text-lg font-semibold">Cambiar contraseña</h2>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Contraseña actual">
          <input className="input" type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" required />
        </Field>
        <Field label="Nueva contraseña" hint="Mínimo 8 caracteres.">
          <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
        </Field>
        <Field label="Repite la nueva contraseña">
          <input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
        </Field>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <button className="btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Cambiar contraseña'}
        </button>
      </form>
    </Card>
  )
}

function RecoveryEmail({ current }: { current: string }) {
  const [email, setEmail] = useState(current)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setMsg(null)
    setBusy(true)
    try {
      await callFunction('admin-users', { action: 'set_recovery_email', email })
      await supabase.auth.refreshSession()
      setMsg({ kind: 'ok', text: 'Correo guardado. Desde ahora entras escribiendo este correo en "Usuario".' })
    } catch (err) {
      setMsg({ kind: 'error', text: (err as Error).message })
    }
    setBusy(false)
  }

  return (
    <Card>
      <h2 className="mb-1 text-lg font-semibold">Correo de recuperación</h2>
      <p className="mb-4 text-sm text-muted">
        Tu correo real sirve para recuperar la contraseña si la olvidas. Al guardarlo, entras con el correo en lugar de tu usuario.
      </p>
      <form onSubmit={submit} className="space-y-4">
        <Field label="Correo">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        {msg && <Notice kind={msg.kind}>{msg.text}</Notice>}
        <button className="btn-primary" disabled={busy || email.trim().toLowerCase() === current}>
          {busy ? 'Guardando…' : 'Guardar correo'}
        </button>
      </form>
    </Card>
  )
}
