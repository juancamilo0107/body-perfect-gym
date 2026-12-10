import { useState, type FormEvent } from 'react'
import { Logo } from '../components/Logo'
import { Field, Modal, Notice } from '../components/ui'
import { loginEmail } from '../lib/roles'
import { supabase } from '../lib/supabase'

export function Login() {
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [forgotOpen, setForgotOpen] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    const { error } = await supabase.auth.signInWithPassword({ email: loginEmail(user), password })
    setBusy(false)
    if (error) {
      if (error.code === 'user_banned') setError('Este usuario está desactivado. Habla con el dueño.')
      else if (error.status === 429) setError('Demasiados intentos. Espera unos minutos.')
      else setError('Usuario o contraseña incorrectos.')
    }
  }

  return (
    <div className="grid min-h-dvh place-items-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo className="h-32 w-36" />
          <h1 className="mt-4 text-3xl font-bold">Body Perfect Gym</h1>
          <p className="mt-1 text-muted">Domina tu mente para mejorar tu cuerpo</p>
        </div>
        <form onSubmit={submit} className="glass space-y-4 p-6">
          <Field label="Usuario">
            <input
              className="input"
              value={user}
              onChange={(e) => setUser(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="username"
              required
            />
          </Field>
          <Field label="Contraseña">
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </Field>
          {error && <Notice kind="error">{error}</Notice>}
          <button className="btn-primary w-full" disabled={busy}>
            {busy ? 'Entrando…' : 'Entrar'}
          </button>
          <button type="button" className="w-full py-2 text-sm text-muted hover:text-accent" onClick={() => setForgotOpen(true)}>
            ¿Olvidaste tu contraseña?
          </button>
        </form>
      </div>
      <ForgotPassword open={forgotOpen} onClose={() => setForgotOpen(false)} />
    </div>
  )
}

function ForgotPassword({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError('')
    const redirectTo = window.location.origin + window.location.pathname
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim().toLowerCase(), { redirectTo })
    setBusy(false)
    if (error) setError('No se pudo enviar el correo. Intenta más tarde.')
    else setSent(true)
  }

  return (
    <Modal title="Recuperar contraseña" open={open} onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-muted">
          Solo el dueño recupera su contraseña por correo. Si eres parte del personal, pídele al dueño o a un
          administrador que te asigne una nueva.
        </p>
        {sent ? (
          <Notice kind="ok">Si el correo está registrado, te llegará un enlace para crear una nueva contraseña. Ábrelo en este mismo equipo.</Notice>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <Field label="Correo del dueño">
              <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </Field>
            {error && <Notice kind="error">{error}</Notice>}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? 'Enviando…' : 'Enviar enlace'}
            </button>
          </form>
        )}
      </div>
    </Modal>
  )
}
