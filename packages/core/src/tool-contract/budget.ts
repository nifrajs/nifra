import { type EffectCost, normalizeEffectMetadata } from "../ledger.ts"

/** Consume dimensionless resource counters within configured limits. */
export interface ToolBudget {
  readonly consume: (cost: EffectCost | undefined) => boolean
  readonly snapshot: () => EffectCost
}

/** Set counter limits and optional initial consumption. */
export interface CreateToolBudgetOptions {
  readonly limits: EffectCost
  readonly initial?: EffectCost
}

/** Create a budget that checks all counters before charging any. */
export function createToolBudget(options: CreateToolBudgetOptions): ToolBudget {
  const limits = normalizeCost(options.limits, "tool budget limits")
  const spent = normalizeCost(options.initial ?? {}, "tool budget initial")
  for (const [axis, value] of Object.entries(spent)) {
    if ((limits[axis] ?? 0) < value) {
      throw new RangeError(`tool budget: initial ${axis} exceeds its limit`)
    }
  }
  return {
    consume(cost) {
      const next = normalizeCost(cost ?? {}, "tool cost")
      for (const [axis, value] of Object.entries(next)) {
        if ((limits[axis] ?? 0) < (spent[axis] ?? 0) + value) return false
      }
      for (const [axis, value] of Object.entries(next)) spent[axis] = (spent[axis] ?? 0) + value
      return true
    },
    snapshot() {
      return Object.freeze({ ...spent })
    },
  }
}

function normalizeCost(value: EffectCost, label: string): Record<string, number> {
  try {
    const normalized = normalizeEffectMetadata({ cost: value }).cost
    return { ...(normalized ?? {}) }
  } catch (error) {
    throw new TypeError(`${label}: ${error instanceof Error ? error.message : "invalid cost"}`)
  }
}
