import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../auth/AuthContext'
import { ROLE_LABEL } from '../lib/roles'
import { useSettings } from '../lib/settings'
import { Icon } from './Icon'
import { Logo } from './Logo'
import { NAV_ITEMS } from './nav'

/** Solicitudes de autorización pendientes, en tiempo real. */
function usePendingAuthorizations(enabled: boolean) {
  const [count, setCount] = useState(0)
  useEffect(() => {
    if (!enabled) return
    const load = () =>
      supabase.from('authorizations').select('id', { count: 'exact', head: true }).eq('status', 'pending').then(({ count }) => setCount(count ?? 0))
    load()
    const channel = supabase
      .channel(`pending-auth-${crypto.randomUUID()}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'authorizations' }, load)
      .subscribe()
    return () => {
      supabase.removeChannel(channel)
    }
  }, [enabled])
  return count
}

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const { profile, signOut } = useAuth()
  const { settings } = useSettings()
  const pending = usePendingAuthorizations(profile?.role === 'owner' || profile?.role === 'admin')
  const items = NAV_ITEMS.filter(
    (i) => profile && i.roles.includes(profile.role) && (!i.needsInitialLoad || settings?.initial_load_enabled),
  )

  return (
    // En el cajón todo el contenido se desplaza junto, para que "Cerrar sesión" siempre se alcance
    <div className={onNavigate ? 'h-full overflow-y-auto overscroll-contain' : 'flex h-full flex-col'}>
      <div className={`flex items-center gap-3 pt-5 pb-6 pl-4 ${onNavigate ? "pr-16" : "pr-4"}`}>
        <Logo />
        <div className="min-w-0">
          <p className="font-display text-lg leading-tight font-bold">{settings?.name ?? 'Body Perfect Gym'}</p>
          <p className="truncate text-xs text-muted">Gestión</p>
        </div>
      </div>

      <nav className={`space-y-1 px-3 ${onNavigate ? '' : 'flex-1 overflow-y-auto'}`} aria-label="Menú principal">
        {items.map((item) => (
          <NavLink
            key={item.to}
            to={item.to}
            end={item.to === '/'}
            onClick={onNavigate}
            className={({ isActive }) =>
              `flex min-h-11 items-center gap-3 rounded-xl border px-3 font-medium transition ${
                isActive
                  ? 'border-brand/70 bg-brand/15 text-ink shadow-[0_0_18px_rgb(247_148_29/0.35)]'
                  : 'border-transparent text-muted hover:translate-x-[3px] hover:text-ink'
              }`
            }
          >
            {({ isActive }) => (
              <>
                <Icon name={item.icon} className={`size-5 ${isActive ? 'text-brand' : ''}`} />
                {item.label}
                {item.showPending && pending > 0 && (
                  <span className="ml-auto grid min-w-6 place-items-center rounded-full bg-warn px-1.5 text-xs font-bold text-bg">{pending}</span>
                )}
              </>
            )}
          </NavLink>
        ))}
      </nav>

      <div
        className="mt-3 border-t border-line p-4"
        style={onNavigate ? { paddingBottom: 'calc(env(safe-area-inset-bottom) + 6rem)' } : undefined}
      >
        <p className="truncate font-semibold">{profile?.full_name}</p>
        <p className="mb-3 text-sm text-muted">{profile && ROLE_LABEL[profile.role]}</p>
        <button type="button" className="btn-ghost w-full" onClick={signOut}>
          <Icon name="logout" />
          Cerrar sesión
        </button>
      </div>
    </div>
  )
}

export function Layout() {
  const [open, setOpen] = useState(false)
  const { settings } = useSettings()

  return (
    <div className="min-h-dvh lg:pl-72">
      {/* Panel fijo en pantallas anchas */}
      <aside className="no-print glass fixed inset-y-0 left-0 z-30 hidden w-72 rounded-none border-y-0 border-l-0 lg:block">
        <SidebarContent />
      </aside>

      {/* Barra superior en tablet vertical y celular */}
      <header className="no-print glass sticky top-0 z-20 flex items-center gap-3 rounded-none border-x-0 border-t-0 px-3 py-2 lg:hidden">
        <button type="button" className="btn-ghost size-11 p-0" onClick={() => setOpen(true)} aria-label="Abrir menú">
          <Icon name="menu" />
        </button>
        <p className="font-display text-lg font-bold">{settings?.name ?? 'Body Perfect Gym'}</p>
      </header>

      {/* Cajón */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <aside
            className="glass absolute top-0 left-0 h-dvh w-[min(20rem,85vw)] overflow-hidden rounded-none rounded-r-2xl border-l-0"
            style={{ background: 'rgb(22 19 15 / 0.97)' }}
          >
            <div className="absolute top-4 right-3 z-10">
              <button type="button" className="btn-ghost size-11 p-0" onClick={() => setOpen(false)} aria-label="Cerrar menú">
                <Icon name="x" />
              </button>
            </div>
            <SidebarContent onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}

      <main className="mx-auto w-full max-w-6xl p-4 sm:p-6 lg:p-8">
        <Outlet />
      </main>
    </div>
  )
}
