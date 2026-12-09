import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { supabase } from './supabase'
import { useAuth } from '../auth/AuthContext'

export interface HourRange {
  from: string
  to: string
}
export interface OpeningDay {
  day: string
  closed: boolean
  ranges: HourRange[]
}
export interface GymSettings {
  name: string
  slogan: string
  since_year: number | null
  address: string
  address_notes: string
  phone: string
  whatsapp: string
  opening_hours: OpeningDay[]
  reminder_days: number[]
  active_members_goal: number
  monthly_income_goal: number | null
  whatsapp_template: string
  initial_load_enabled: boolean
  max_freeze_days: number
  default_hourly_rate: number
  default_monthly_salary: number
}

interface SettingsState {
  settings: GymSettings | null
  reload: () => Promise<void>
}

const SettingsContext = createContext<SettingsState>({ settings: null, reload: async () => {} })

export function SettingsProvider({ children }: { children: ReactNode }) {
  const { profile } = useAuth()
  const [settings, setSettings] = useState<GymSettings | null>(null)

  const reload = useCallback(async () => {
    const { data } = await supabase.from('gym_settings').select('*').eq('id', 1).maybeSingle()
    if (data)
      setSettings({
        ...data,
        monthly_income_goal: data.monthly_income_goal === null ? null : Number(data.monthly_income_goal),
        default_hourly_rate: Number(data.default_hourly_rate),
        default_monthly_salary: Number(data.default_monthly_salary),
      })
  }, [])

  useEffect(() => {
    if (profile) reload()
    else setSettings(null)
  }, [profile, reload])

  return <SettingsContext.Provider value={{ settings, reload }}>{children}</SettingsContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export const useSettings = () => useContext(SettingsContext)
