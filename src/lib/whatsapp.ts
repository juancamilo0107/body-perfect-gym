import { formatDate, formatMoney } from './format'
import type { MemberOverview, Plan } from './members'
import type { PaymentMethod } from './sales'
import { supabase } from './supabase'

/** Número para wa.me: 57 + celular colombiano de 10 dígitos. */
export function waNumber(phone: string): string {
  const d = phone.replace(/\D/g, '')
  if (d.length === 12 && d.startsWith('57')) return d
  return `57${d}`
}

export function paymentMethodsText(methods: PaymentMethod[]): string {
  const parts = methods.filter((m) => m.active).map((m) => (m.details ? `${m.name} ${m.details}` : m.name))
  if (parts.length <= 1) return parts.join('')
  return `${parts.slice(0, -1).join(', ')} o ${parts.at(-1)}`
}

export function fillTemplate(
  template: string,
  member: Pick<MemberOverview, 'full_name' | 'last_plan' | 'due_date' | 'last_plan_id'>,
  plans: Plan[],
  methods: PaymentMethod[],
): string {
  const plan = plans.find((p) => p.id === member.last_plan_id)
  const firstName = member.full_name.split(' ')[0]
  return template
    .replaceAll('{nombre}', firstName)
    .replaceAll('{plan}', member.last_plan ?? plan?.name ?? '')
    .replaceAll('{fecha_vencimiento}', formatDate(member.due_date))
    .replaceAll('{valor}', plan ? formatMoney(plan.price) : '')
    .replaceAll('{medios_pago}', paymentMethodsText(methods))
}

/**
 * Abre WhatsApp con el mensaje listo y deja registro como "preparado".
 * No envía nada: el mensaje lo envía la persona desde su WhatsApp.
 */
export async function openReminder(member: MemberOverview, message: string): Promise<void> {
  const url = `https://wa.me/${waNumber(member.phone)}?text=${encodeURIComponent(message)}`
  window.open(url, '_blank', 'noopener')
  if (member.due_date) {
    await supabase.from('reminders').insert({
      member_id: member.id,
      due_date: member.due_date,
      days_before: member.days_left ?? 0,
      phone: member.phone,
      message,
    })
  }
}
