import { useCallback, useEffect, useState } from 'react'
import { supabase } from './supabase'

export interface CashSession {
  id: string
  shift_type_id: string
  shift_name: string
  business_date: string
  opening_amount: number
  opened_by: string
  opened_at: string
  status: 'open' | 'closed'
  expected_cash: number | null
  counted_cash: number | null
  difference: number | null
  close_notes: string | null
  closed_by: string | null
  closed_at: string | null
  cash_sales: number
  non_cash_sales: number
  cash_in: number
  cash_out: number
}

const NUMS = ['opening_amount', 'expected_cash', 'counted_cash', 'difference', 'cash_sales', 'non_cash_sales', 'cash_in', 'cash_out'] as const

export function toSession(row: Record<string, unknown>): CashSession {
  const s = { ...row } as Record<string, unknown>
  for (const k of NUMS) s[k] = s[k] === null || s[k] === undefined ? null : Number(s[k])
  return s as unknown as CashSession
}

export const expectedOf = (s: CashSession) => s.opening_amount + s.cash_sales + s.cash_in - s.cash_out

/** Caja abierta en este momento (o null). */
export function useOpenSession() {
  const [session, setSession] = useState<CashSession | null | undefined>(undefined)
  const reload = useCallback(async () => {
    const { data } = await supabase.from('cash_session_summary').select('*').eq('status', 'open').maybeSingle()
    setSession(data ? toSession(data) : null)
  }, [])
  useEffect(() => {
    reload()
  }, [reload])
  return { session, reload }
}
