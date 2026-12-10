export interface PaymentMethod {
  id: string
  name: string
  details: string
  is_cash: boolean
  active: boolean
}

export interface SaleRow {
  id: string
  receipt_number: number
  member_id: string | null
  cashier_id: string
  sale_date: string
  subtotal: number
  discount: number
  discount_reason: string | null
  promotion_name: string | null
  promotion_discount: number
  total: number
  notes: string
  status: 'active' | 'voided'
  void_reason: string | null
  voided_at: string | null
  voided_by: string | null
  created_at: string
}

export interface PaymentRow {
  id: string
  sale_id: string
  method_name: string
  is_cash: boolean
  amount: number
  is_installment: boolean
  received_by: string
  paid_at: string
  status: 'active' | 'voided'
  void_reason: string | null
}

export interface SaleItemRow {
  id: string
  description: string
  duration_unit: 'months' | 'days' | null
  duration_qty: number | null
  unit_price: number
  quantity: number
  line_total: number
}

export const num = <T extends Record<string, unknown>>(row: T, keys: (keyof T)[]): T => {
  const copy = { ...row }
  for (const k of keys) copy[k] = Number(copy[k]) as T[keyof T]
  return copy
}

/** Traduce los errores de las funciones SQL a un mensaje para el usuario. */
export function rpcMessage(error: { message?: string; code?: string } | null): string {
  if (!error) return ''
  if (error.code === '42501') return error.message || 'No tienes permiso para esta operación.'
  if (error.message && !error.message.includes('fetch'))
    return error.message.replace(/socios/g, 'usuarios').replace(/socio/g, 'usuario').replace(/Socio/g, 'Usuario')
  return 'No se pudo completar. Revisa la conexión e intenta de nuevo.'
}
