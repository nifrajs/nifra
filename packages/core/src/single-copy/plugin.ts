import { statSync } from "node:fs"
import { join, relative, sep } from "node:path"
import type { BunPlugin } from "bun"
import {
  inside,
  OWN_FILE_QUERY,
  REDIRECTABLE,
  type SingleCopyOptions,
  type SingleCopyPlan,
  type SingleCopyRedirect,
} from "./declaration.ts"
import { planSingleCopy, reachesAppCopy } from "./discovery.ts"

const escapeRegexLiteral = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/** The module a foreign file should become: the same relative file inside the winning copy. */
const counterpart = (redirect: SingleCopyRedirect, path: string): string | undefined => {
  const rel = relative(redirect.from, path)
  if (rel === "" || rel.startsWith(`..${sep}`)) return undefined
  const target = join(redirect.to, rel)
  try {
    return statSync(target).isFile() ? target : undefined
  } catch {
    return undefined
  }
}

/** A re-export of the winning file, written so both module systems keep working. */
const reexport = (target: string): string => {
  const from = JSON.stringify(target)
  return (
    `export * from ${from};\n` +
    `import * as __singleCopy from ${from};\n` +
    `export default __singleCopy.default ?? __singleCopy;\n`
  )
}

/** A resolver plugin usable during builds or at runtime. */
export interface SingleCopyPlugin extends BunPlugin {
  /** What it will do, computed once at construction. Exposed so a caller can report it. */
  readonly plan: SingleCopyPlan
}

/** Pin every declared package to the app's copy. */
export function buildPlugin(
  options: SingleCopyOptions,
  resolveSync: (path: string, root: string) => string,
): SingleCopyPlugin {
  const plan = planSingleCopy(options)
  const declared = plan.declared
  return {
    name: "nifra-single-copy",
    plan,
    setup(build) {
      // `Bun.plugin` leaves `config` unset although the type says otherwise; only `Bun.build` sets it.
      const bundling = build.config !== undefined
      if (declared.length > 0) {
        const exact = declared.filter((entry) => !entry.endsWith("/*")).map(escapeRegexLiteral)
        const scopes = declared
          .filter((entry) => entry.endsWith("/*"))
          .map((entry) => `${escapeRegexLiteral(entry.slice(0, -1))}[^/]+`)
        // Subpaths pin too, for exact names and scope patterns alike: `@nifrajs/core/server` must
        // resolve to the same copy as `@nifrajs/core`, or a deep import quietly splits the package.
        const alternatives = [...exact, ...scopes].map((name) => `${name}(?:/.*)?`)
        if (alternatives.length > 0) {
          const filter = new RegExp(`^(?:${alternatives.join("|")})$`)
          build.onResolve({ filter }, (args) => {
            // Bun 1.5 also sends explicit lookups through the preload. Tools probing another
            // project with Bun.resolveSync or createRequire must see that project's install.
            if (
              !bundling &&
              !inside(plan.root, args.importer) &&
              ((args.kind === "dynamic-import" && args.importer === args.resolveDir) ||
                (args.kind === "require-resolve" && args.importer.endsWith(`${sep}package.json`)))
            )
              return undefined
            if (reachesAppCopy(args.path, args.importer, plan.root)) return undefined
            try {
              return { path: resolveSync(args.path, plan.root) }
            } catch {
              // Not installed for the app, so there is nothing to dedupe TO. Forcing a resolution here
              // would turn a working import into a build failure.
              return undefined
            }
          })
        }
      }
      if (plan.redirects.length === 0) return

      const roots = plan.redirects.map((redirect) => escapeRegexLiteral(redirect.from)).join("|")
      // Anchored at the foreign roots so the winning copy can never match itself. It must not: this
      // hook has to return contents for everything it matches, and re-emitting a CommonJS entry as an
      // ES module is how `Export named 'useEffect' not found` happens.
      const filter = new RegExp(`^(?:${roots})[/\\\\].*${REDIRECTABLE.source}`)
      build.onLoad({ filter }, (args) => {
        for (const redirect of plan.redirects) {
          const target = counterpart(redirect, args.path)
          if (target === undefined) continue
          return { contents: reexport(target), loader: "js" }
        }
        const owner = plan.redirects.find((redirect) => inside(redirect.from, args.path))
        if (owner !== undefined && options.onSkip !== undefined) {
          options.onSkip({
            package: owner.package,
            from: args.path,
            to: owner.to,
            fromVersion: owner.version,
            toVersion: owner.version,
            reason: "no-counterpart",
            detail: `${relative(owner.from, args.path)} has no file at the same path in the app's copy, so it loads from the linked copy and its module state is not shared`,
          })
        }
        // The file loads as it is, in its own module format. A bundler takes `undefined` for that. A
        // runtime `onLoad` must return an object, and source returned from here loads as an ES module,
        // which empties a CommonJS file's exports - so the runtime gets a re-export of the file under a
        // query the filter's `$` cannot match, which Bun then loads natively from its own directory.
        // There its `__filename` and `import.meta.url` carry the query; the bundler cannot resolve it.
        if (bundling) return undefined
        return { contents: reexport(`${args.path}${OWN_FILE_QUERY}`), loader: "js" }
      })
    },
  }
}
