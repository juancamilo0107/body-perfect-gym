import { useAuth } from '../auth/AuthContext'
import { Card } from '../components/ui'
import { formatTime } from '../lib/format'
import { useSettings } from '../lib/settings'

/** Fecha de hoy en Bogotá, sin depender de la zona del equipo. */
function todayInBogota() {
  return new Intl.DateTimeFormat('es-CO', { timeZone: 'America/Bogota', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(new Date())
}

export function Home() {
  const { profile } = useAuth()
  const { settings } = useSettings()
  const firstName = profile?.full_name.split(' ')[0] ?? ''

  return (
    <>
      <div className="mb-6">
        <p className="text-sm text-muted capitalize">{todayInBogota()}</p>
        <h1 className="text-3xl font-bold">Hola, {firstName}</h1>
        {settings?.slogan && <p className="mt-1 text-cyan">{settings.slogan}</p>}
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <Card>
          <h2 className="mb-3 text-lg font-semibold">Horarios</h2>
          <ul className="space-y-2">
            {settings?.opening_hours.map((d) => (
              <li key={d.day} className="flex flex-wrap justify-between gap-2">
                <span className="text-muted">{d.day}</span>
                <span className="font-medium">
                  {d.closed || d.ranges.length === 0 ? 'Cerrado' : d.ranges.map((r) => `${formatTime(r.from)} – ${formatTime(r.to)}`).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </Card>
        <Card>
          <h2 className="mb-3 text-lg font-semibold">{settings?.name}</h2>
          <p>{settings?.address}</p>
          {settings?.address_notes && <p className="mt-1 text-sm text-muted">{settings.address_notes}</p>}
          <p className="mt-3 text-sm">
            <span className="text-muted">Teléfono y WhatsApp:</span> {settings?.phone}
          </p>
        </Card>
      </div>
    </>
  )
}
