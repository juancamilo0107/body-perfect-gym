import type { Session } from '@supabase/supabase-js'
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from '../lib/supabase'
import type { Role } from '../lib/roles'

export interface Profile {
  id: string
  username: string
  full_name: string
  role: Role
  active: boolean
  must_change_password: boolean
}

interface AuthState {
  loading: boolean
  session: Session | null
  profile: Profile | null
  /** El usuario llegó desde el enlace de "Olvidé mi contraseña" */
  recovering: boolean
  refreshProfile: () => Promise<void>
  signOut: () => Promise<void>
  finishRecovery: () => void
}

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)
  const [recovering, setRecovering] = useState(false)
  // Para qué cuenta se cargó el perfil: evita mostrar "no está activo" mientras se carga tras entrar
  const [profileFor, setProfileFor] = useState<string | null>(null)

  const loadProfile = useCallback(async (s: Session | null) => {
    if (!s) {
      setProfile(null)
      setProfileFor(null)
      return
    }
    const { data } = await supabase
      .from('profiles')
      .select('id, username, full_name, role, active, must_change_password')
      .eq('id', s.user.id)
      .maybeSingle()
    setProfile(data && data.active ? (data as Profile) : null)
    setProfileFor(s.user.id)
  }, [])

  useEffect(() => {
    let mounted = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!mounted) return
      setSession(data.session)
      await loadProfile(data.session)
      setLoading(false)
    })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      setSession(s)
      // Fuera del callback para no bloquear el cliente de Auth
      setTimeout(() => {
        loadProfile(s).finally(() => setLoading(false))
      }, 0)
    })
    return () => {
      mounted = false
      sub.subscription.unsubscribe()
    }
  }, [loadProfile])

  const value: AuthState = {
    loading: loading || (!!session && profileFor !== session.user.id),
    session,
    profile,
    recovering,
    refreshProfile: () => loadProfile(session),
    signOut: async () => {
      await supabase.auth.signOut()
      setProfile(null)
    },
    finishRecovery: () => setRecovering(false),
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth fuera de AuthProvider')
  return ctx
}
