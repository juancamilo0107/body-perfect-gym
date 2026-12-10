import type { ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { Layout } from './components/Layout'
import { Notice, Spinner } from './components/ui'
import { isManager } from './lib/roles'
import { SettingsProvider } from './lib/settings'
import { Account } from './pages/Account'
import { Authorizations } from './pages/Authorizations'
import { Cash } from './pages/Cash'
import { Clock } from './pages/Clock'
import { Expenses } from './pages/Expenses'
import { History } from './pages/History'
import { Import } from './pages/Import'
import { Expirations } from './pages/Expirations'
import { Home } from './pages/Home'
import { InitialLoad } from './pages/InitialLoad'
import { Login } from './pages/Login'
import { MemberDetail } from './pages/MemberDetail'
import { MemberForm } from './pages/MemberForm'
import { MyShifts } from './pages/MyShifts'
import { Members } from './pages/Members'
import { Plans } from './pages/Plans'
import { Products } from './pages/Products'
import { Promotions } from './pages/Promotions'
import { Raffle } from './pages/Raffle'
import { Receipt } from './pages/Receipt'
import { Reports } from './pages/Reports'
import { Sell } from './pages/Sell'
import { SetPassword } from './pages/SetPassword'
import { Settings } from './pages/Settings'
import { Trainers } from './pages/Trainers'
import { Users } from './pages/Users'

function ManagersOnly({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  return isManager(profile?.role) ? children : <Navigate to="/" replace />
}

function Gate() {
  const { loading, session, profile, recovering, signOut } = useAuth()

  if (loading) return <div className="grid min-h-dvh place-items-center"><Spinner /></div>
  if (!session) return <Login />
  if (!profile) {
    return (
      <div className="grid min-h-dvh place-items-center p-4">
        <div className="max-w-sm space-y-4 text-center">
          <Notice kind="error">Tu usuario no está activo en el sistema. Habla con el dueño.</Notice>
          <button type="button" className="btn-ghost" onClick={signOut}>Cerrar sesión</button>
        </div>
      </div>
    )
  }
  if (recovering || profile.must_change_password) return <SetPassword />

  return (
    <SettingsProvider>
      <HashRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Home />} />
            <Route path="usuarios" element={<Members />} />
            <Route path="usuarios/nuevo" element={<MemberForm />} />
            <Route path="usuarios/:id" element={<MemberDetail />} />
            <Route path="usuarios/:id/editar" element={<MemberForm />} />
            <Route path="vencimientos" element={<Expirations />} />
            <Route path="vender" element={<Sell />} />
            <Route path="ventas/:id" element={<Receipt />} />
            <Route path="caja" element={<Cash />} />
            <Route path="historial" element={<History />} />
            <Route path="productos" element={<Products />} />
            <Route path="reloj" element={<Clock />} />
            <Route path="mis-turnos" element={<MyShifts />} />
            <Route path="entrenadores" element={<ManagersOnly><Trainers /></ManagersOnly>} />
            <Route path="gastos" element={<ManagersOnly><Expenses /></ManagersOnly>} />
            <Route path="reportes" element={<ManagersOnly><Reports /></ManagersOnly>} />
            <Route path="planes" element={<Plans />} />
            <Route path="autorizaciones" element={<ManagersOnly><Authorizations /></ManagersOnly>} />
            <Route path="promociones" element={<ManagersOnly><Promotions /></ManagersOnly>} />
            <Route path="rifa" element={<ManagersOnly><Raffle /></ManagersOnly>} />
            <Route path="importar" element={<ManagersOnly><Import /></ManagersOnly>} />
            <Route path="carga-inicial" element={<ManagersOnly><InitialLoad /></ManagersOnly>} />
            <Route path="personal" element={<ManagersOnly><Users /></ManagersOnly>} />
            <Route path="configuracion" element={<ManagersOnly><Settings /></ManagersOnly>} />
            <Route path="mi-cuenta" element={<Account />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </HashRouter>
    </SettingsProvider>
  )
}

export default function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  )
}
