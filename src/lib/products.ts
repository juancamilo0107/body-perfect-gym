import { supabase } from './supabase'

export interface Product {
  id: string
  name: string
  purchase_price: number
  sale_price: number
  stock: number
  min_stock: number
  active: boolean
}

export interface InventoryMovement {
  id: string
  product_id: string
  kind: 'purchase' | 'sale' | 'sale_void' | 'waste' | 'adjustment'
  quantity: number
  unit_cost: number
  stock_after: number
  reason: string
  created_by: string
  created_at: string
}

export const MOVEMENT_LABEL: Record<InventoryMovement['kind'], string> = {
  purchase: 'Compra',
  sale: 'Venta',
  sale_void: 'Venta anulada',
  waste: 'Merma',
  adjustment: 'Ajuste',
}

export const toProduct = (row: Record<string, unknown>) =>
  ({ ...row, purchase_price: Number(row.purchase_price), sale_price: Number(row.sale_price) }) as Product

export const isLowStock = (p: Product) => p.active && p.stock <= p.min_stock

/** Productos activos con stock en el mínimo o por debajo. */
export async function fetchLowStock(): Promise<Product[]> {
  const { data } = await supabase.from('products').select('*').eq('active', true).order('name')
  return (data ?? []).map(toProduct).filter(isLowStock)
}
