import { useCallback, useEffect, useState } from 'react'
import type { MemberOverview, Plan } from './members'
import type { PaymentMethod } from './sales'
import { supabase } from './supabase'

export interface DueData {
  members: MemberOverview[]
  plans: Plan[]
  methods: PaymentMethod[]
  /** "memberId|due_date" de los recordatorios ya preparados */
  reminded: Set<string>
}

/** Usuarios con su vencimiento, planes, métodos y recordatorios preparados. */
export function useDueData() {
  const [data, setData] = useState<DueData | null>(null)

  const load = useCallback(async () => {
    const [m, p, pm, r] = await Promise.all([
      supabase.from('member_overview').select('*').not('due_date', 'is', null).order('due_date'),
      supabase.from('plans').select('*'),
      supabase.from('payment_methods').select('*').eq('active', true).order('sort_order'),
      supabase.from('reminders').select('member_id, due_date').gte('prepared_at', new Date(Date.now() - 60 * 86400000).toISOString()),
    ])
    setData({
      members: (m.data ?? []).map((x) => ({ ...x, balance: Number(x.balance) })) as MemberOverview[],
      plans: (p.data ?? []).map((x) => ({ ...x, price: Number(x.price) })) as Plan[],
      methods: (pm.data ?? []) as PaymentMethod[],
      reminded: new Set((r.data ?? []).map((x) => `${x.member_id}|${x.due_date}`)),
    })
  }, [])

  useEffect(() => {
    load()
  }, [load])

  return { data, reload: load }
}
