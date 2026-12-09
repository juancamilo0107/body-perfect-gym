export type AuthAction = 'discount' | 'void_sale' | 'void_payment' | 'freeze' | 'negative_stock'

export interface AuthorizationRow {
  id: string
  action: AuthAction
  payload: Record<string, unknown>
  summary: string
  reason: string
  requested_by: string
  method: 'pin' | 'remote'
  status: 'pending' | 'approved' | 'rejected' | 'used' | 'cancelled'
  decided_by: string | null
  decided_at: string | null
  used_at: string | null
  created_at: string
}

export const ACTION_LABEL: Record<AuthAction, string> = {
  discount: 'Descuento',
  void_sale: 'Anular venta',
  void_payment: 'Anular pago',
  freeze: 'Congelar membresía',
  negative_stock: 'Vender sin stock',
}

export const AUTH_STATUS_LABEL: Record<AuthorizationRow['status'], string> = {
  pending: 'Pendiente',
  approved: 'Aprobada',
  rejected: 'Rechazada',
  used: 'Aprobada y aplicada',
  cancelled: 'Cancelada',
}

/** Acciones que la base ejecuta sola cuando el dueño aprueba a distancia. */
export const EXECUTES_ON_APPROVAL: AuthAction[] = ['void_sale', 'void_payment', 'freeze']
