import { useState, type FormEvent } from 'react'
import { useAuth } from '../auth/AuthContext'
import { Logo } from '../components/Logo'
import { Field, Notice } from '../components/ui'
import { supabase } from '../lib/supabase'

/** Pantalla obligatoria: primer ingreso con contraseña temporal o enlace de recuperación. */
export function SetPassword() {
  const { profile, recovering, refreshProfile, finishRecovery, signOut } = useAuth()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    if (password.length < 8) return setError('La contraseña debe tener al menos 8 caracteres.')
    if (password !== confirm) return setError('Las contraseñas no coinciden.')
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password })
    if (error) {
      setBusy(false)
      return setError(
        error.code === 'same_password' ? 'La nueva contraseña debe ser distinta de la anterior.' : 'No se pudo cambiar la contraseña.',
      )
    }
    await supabase.rpc('mark_password_changed')
    await refreshProfile()
    finishRecovery()
    setBusy(false)
  }

  return (
    <div className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center text-center">
          <Logo className="h-20 w-32" />
          <h1 className="mt-4 text-2xl font-bold">Crea tu contraseña</h1>
          <p className="mt-1 text-muted">
            {recovering ? 'Escribe tu nueva contraseña.' : `Hola, ${profile?.full_name ?? ''}. Cambia la contraseña temporal para continuar.`}
          </p>
        </div>
        <form onSubmit={submit} className="glass space-y-4 p-6">
          <Field label="Nueva contraseña" hint="Mínimo 8 caracteres.">
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
          </Field>
          <Field label="Repite la contraseña">
            <input className="input" type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </Field>
          {error && <Notice kind="error">{error}</Notice>}
          <button className="btn-primary w-full" disabled={busy}>
            {busy ? 'Guardando…' : 'Guardar contraseña'}
          </button>
          <button type="button" className="w-full py-2 text-sm text-muted hover:text-ink" onClick={signOut}>
            Cerrar sesión
          </button>
        </form>
      </div>
    </div>
  )
}
