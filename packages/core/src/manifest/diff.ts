import type { DataClassification } from "../classification.ts"
import { type DiffSeverity, diffRouteSnapshots, type RouteChange } from "../diff.ts"
import { routeKey } from "./build.ts"
import type { NifraManifest, NifraManifestRoute } from "./types.ts"

/** Describe one difference between route manifests. */
export interface NifraManifestChange {
  readonly severity: DiffSeverity
  readonly method: string
  readonly path: string
  readonly section: RouteChange["section"] | "assurance" | "capabilities" | "classification"
  readonly field?: string
  readonly message: string
}

/** Summarize compatibility changes across two manifests. */
export interface NifraManifestDiff {
  readonly changes: readonly NifraManifestChange[]
  readonly hasBreaking: boolean
}

function listChanges(
  before: readonly string[],
  after: readonly string[],
): {
  added: string[]
  removed: string[]
} {
  return {
    added: after.filter((value) => !before.includes(value)),
    removed: before.filter((value) => !after.includes(value)),
  }
}

const classificationRank = (value: DataClassification | undefined): number =>
  value === undefined ? -1 : value === "public" ? 0 : value === "pii" ? 1 : 2

/** Contract changes reuse the route-diff engine; governance changes fail closed on expanded risk. */
export function diffNifraManifests(before: NifraManifest, after: NifraManifest): NifraManifestDiff {
  const changes: NifraManifestChange[] = [
    ...diffRouteSnapshots(before.routes, after.routes).changes,
  ]
  const previous = new Map(
    before.routes.map((route) => [routeKey(route.method, route.path), route]),
  )
  for (const route of after.routes) {
    const existing = previous.get(routeKey(route.method, route.path))
    const base = { method: route.method, path: route.path } as const

    if (existing !== undefined) {
      const oldRule = existing.assurance?.rule
      const newRule = route.assurance?.rule
      if (oldRule !== newRule) {
        changes.push({
          ...base,
          section: "assurance",
          severity: "breaking",
          message: `assurance rule changed from ${oldRule ?? "unclassified"} to ${newRule ?? "unclassified"}`,
        })
      }
      const oldEvidence = (existing.assurance?.evidence ?? [])
        .map((item) => `${item.id}@${item.source}`)
        .sort()
      const newEvidence = (route.assurance?.evidence ?? [])
        .map((item) => `${item.id}@${item.source}`)
        .sort()
      const assuranceDelta = listChanges(oldEvidence, newEvidence)
      for (const value of assuranceDelta.added) {
        changes.push({
          ...base,
          section: "assurance",
          severity: "compatible",
          message: `assurance evidence added ${value}`,
        })
      }
      for (const value of assuranceDelta.removed) {
        changes.push({
          ...base,
          section: "assurance",
          severity: "breaking",
          message: `assurance evidence removed ${value}`,
        })
      }
    }

    // A new route is diffed against an empty one: the capabilities it declares and the data it returns
    // expand risk as surely as the same change to a route that already existed.
    const old: Partial<NifraManifestRoute> = existing ?? {}
    for (const field of ["declared", "evidenced", "unproven"] as const) {
      const delta = listChanges(old.capabilities?.[field] ?? [], route.capabilities?.[field] ?? [])
      for (const value of delta.added) {
        changes.push({
          ...base,
          section: "capabilities",
          field,
          severity: "breaking",
          message: `${field} capability added ${value}`,
        })
      }
      for (const value of delta.removed) {
        changes.push({
          ...base,
          section: "capabilities",
          field,
          severity: "compatible",
          message: `${field} capability removed ${value}`,
        })
      }
    }
    if (old.capabilities?.covered === true && route.capabilities?.covered !== true) {
      changes.push({
        ...base,
        section: "capabilities",
        severity: "breaking",
        message: "capability provenance coverage lost",
      })
    }

    const beforeClassification = old.classification?.max
    const afterClassification = route.classification?.max
    if (beforeClassification !== afterClassification) {
      const increased =
        classificationRank(afterClassification) > classificationRank(beforeClassification)
      changes.push({
        ...base,
        section: "classification",
        severity:
          increased && classificationRank(afterClassification) > 0 ? "breaking" : "compatible",
        message: `response classification changed from ${beforeClassification ?? "unclassified"} to ${afterClassification ?? "unclassified"}`,
      })
    }
    const oldFields = old.classification?.fields ?? {}
    const newFields = route.classification?.fields ?? {}
    for (const field of new Set([...Object.keys(oldFields), ...Object.keys(newFields)])) {
      const previousTag = oldFields[field]
      const currentTag = newFields[field]
      if (previousTag === currentTag) continue
      const increased = classificationRank(currentTag) > classificationRank(previousTag)
      changes.push({
        ...base,
        section: "classification",
        field,
        severity: increased && classificationRank(currentTag) > 0 ? "breaking" : "compatible",
        message: `response field classification changed from ${previousTag ?? "unclassified"} to ${currentTag ?? "unclassified"}`,
      })
    }
  }
  return Object.freeze({
    changes: Object.freeze(changes),
    hasBreaking: changes.some((change) => change.severity === "breaking"),
  })
}
