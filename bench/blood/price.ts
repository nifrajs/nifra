/** The TypeScript twin of `examples/blood-handlers/src/pricing.blood`: the same arithmetic. */
export interface Order {
  readonly lines: readonly { readonly cents: number; readonly qty: number }[]
}

export function price(order: Order): { total_cents: number; discount_cents: number } {
  let subtotal = 0
  for (const line of order.lines) subtotal += line.cents * line.qty
  const discount = subtotal >= 100_000 ? Math.floor(subtotal / 10) : 0
  return { total_cents: subtotal - discount, discount_cents: discount }
}
