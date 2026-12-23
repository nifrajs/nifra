"use nifra-verified"

export interface OrderActor {
  readonly tenantId: string
  readonly role: "admin" | "member" | "guest"
}

export interface OrderResource {
  readonly tenantId: string
}

/**
 * Pure authorization guard verified by Z3 SMT (`definePolicyProof`).
 * Guests are always denied; authenticated actors may only read resources in their own tenant.
 */
export function canReadOrder(actor: OrderActor, resource: OrderResource): boolean {
  return actor.role !== "guest" && actor.tenantId === resource.tenantId
}

/**
 * Pure refund balance transition verified by Z3 SMT (`defineContractProof`).
 * Guarantees the resulting balance is never negative when `0 <= amount <= balance`.
 */
export function refundBalance(balance: number, amount: number): { readonly remaining: number } {
  return { remaining: balance - amount }
}
