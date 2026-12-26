/**
 * Per-release upgrade recipes, as data. Each recipe declares the mechanical edits a target version
 * needs - dependency pins and exact import-specifier moves - so `nifra upgrade <version>` can apply
 * them deterministically. Recipes are static imports (they bundle) and keyed by target version.
 *
 * Every minor and major release has one, even with no edits: its notes are where a change an app can
 * observe is announced to `nifra upgrade` and `--list`. `check:publish` fails a release without it.
 */

import { recipe as v1_8_0 } from "./1.8.0.ts"
import { recipe as v2_0_0 } from "./2.0.0.ts"
import { recipe as v3_0_0 } from "./3.0.0.ts"
import { recipe as v4_0_0 } from "./4.0.0.ts"
import { recipe as v5_0_0 } from "./5.0.0.ts"
import { recipe as v5_1_0 } from "./5.1.0.ts"
import { recipe as v5_2_0 } from "./5.2.0.ts"
import { recipe as v5_3_0 } from "./5.3.0.ts"
import { recipe as v5_4_0 } from "./5.4.0.ts"
import { recipe as v5_5_0 } from "./5.5.0.ts"
import { recipe as v5_6_0 } from "./5.6.0.ts"
import { recipe as v5_7_0 } from "./5.7.0.ts"
import { recipe as v5_8_0 } from "./5.8.0.ts"
import { recipe as v5_9_0 } from "./5.9.0.ts"
import { recipe as v5_10_0 } from "./5.10.0.ts"
import { recipe as v5_11_0 } from "./5.11.0.ts"
import { recipe as v5_12_0 } from "./5.12.0.ts"
import { recipe as v5_13_0 } from "./5.13.0.ts"
import { recipe as v5_14_0 } from "./5.14.0.ts"
import { recipe as v5_15_0 } from "./5.15.0.ts"
import { recipe as v5_16_0 } from "./5.16.0.ts"
import { recipe as v5_17_0 } from "./5.17.0.ts"
import { recipe as v5_18_0 } from "./5.18.0.ts"
import { recipe as v5_19_0 } from "./5.19.0.ts"
import { recipe as v5_20_0 } from "./5.20.0.ts"
import { recipe as v5_21_0 } from "./5.21.0.ts"
import { recipe as v5_22_0 } from "./5.22.0.ts"

/** A pin rule: every dependency whose name starts with `match` is set to version `to`. */
export interface PinRule {
  /** Package-name prefix, e.g. `@nifrajs/`, or an exact package name. */
  readonly match: string
  /** Bare target version, e.g. `1.8.0`. The range operator (`^`/`~`/exact) is preserved per-spec. */
  readonly to: string
}

/** Move a removed package dependency to its replacement, preserving the consumer's range style. */
export interface DependencyMove {
  readonly from: string
  readonly to: string
  readonly toVersion: string
}

/**
 * A package an import needs that a project may only have had through another package. When a source
 * file imports one of `imports`, or a subpath of one, and the nearest package.json lists `add` in no
 * dependency field, the upgrade adds it at the target version beside the imported package, or beside
 * one of `beside` when the imported package is not listed there.
 */
export interface DependencyAdd {
  /** Import specifiers, matched after the release's import moves. */
  readonly imports: readonly string[]
  readonly add: string
  readonly beside?: readonly string[]
}

/** An exact import-specifier rewrite (string-level, not AST): `from` → `to`. */
export interface ImportMove {
  readonly from: string
  readonly to: string
}

/** A source comment a release stopped honoring. The runner lists each one; it never rewrites it. */
export interface RetiredMarker {
  readonly marker: string
  /** What to write instead, printed beside each comment. */
  readonly instead: string
}

export interface UpgradeRecipe {
  readonly version: string
  readonly pins: readonly PinRule[]
  readonly dependencyMoves?: readonly DependencyMove[]
  readonly importMoves: readonly ImportMove[]
  readonly dependencyAdds?: readonly DependencyAdd[]
  readonly retiredMarkers?: readonly RetiredMarker[]
  /**
   * Syntax-tree rewrites (`../source-rewrites.ts`) by id, run on every source file after the import
   * moves with the project's own TypeScript. An upgrade that needs one refuses to run without it.
   */
  readonly sourceRewrites?: readonly string[]
  /** Human notes printed after the plan - e.g. structural changes the runner deliberately can't do. */
  readonly notes?: readonly string[]
  /**
   * The fixed-group packages whose behaviour the notes describe changing (a tool such as
   * `@nifrajs/cli` is listed itself when what it does changes). `nifra upgrade` marks the release as
   * no announced behaviour change for a project that loads none of them. Omitted, every project is
   * treated as affected.
   */
  readonly affects?: readonly string[]
}

const RECIPES: Record<string, UpgradeRecipe> = {
  [v1_8_0.version]: v1_8_0,
  [v2_0_0.version]: v2_0_0,
  [v3_0_0.version]: v3_0_0,
  [v4_0_0.version]: v4_0_0,
  [v5_0_0.version]: v5_0_0,
  [v5_1_0.version]: v5_1_0,
  [v5_2_0.version]: v5_2_0,
  [v5_3_0.version]: v5_3_0,
  [v5_4_0.version]: v5_4_0,
  [v5_5_0.version]: v5_5_0,
  [v5_6_0.version]: v5_6_0,
  [v5_7_0.version]: v5_7_0,
  [v5_8_0.version]: v5_8_0,
  [v5_9_0.version]: v5_9_0,
  [v5_10_0.version]: v5_10_0,
  [v5_11_0.version]: v5_11_0,
  [v5_12_0.version]: v5_12_0,
  [v5_13_0.version]: v5_13_0,
  [v5_14_0.version]: v5_14_0,
  [v5_15_0.version]: v5_15_0,
  [v5_16_0.version]: v5_16_0,
  [v5_17_0.version]: v5_17_0,
  [v5_18_0.version]: v5_18_0,
  [v5_19_0.version]: v5_19_0,
  [v5_20_0.version]: v5_20_0,
  [v5_21_0.version]: v5_21_0,
  [v5_22_0.version]: v5_22_0,
}

export function getRecipe(version: string): UpgradeRecipe | undefined {
  return RECIPES[version]
}

/** Available target versions, ascending. */
export function listRecipeVersions(): string[] {
  return Object.keys(RECIPES).sort((a, b) => compareVersions(a, b))
}

function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number)
  const pb = b.split(".").map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (diff !== 0) return diff
  }
  return 0
}
