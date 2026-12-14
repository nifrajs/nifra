/**
 * `nifra_types` - the EXACT TypeScript of every exported `@nifrajs/*` symbol. The corpus is `types.json`
 * (written into this package by `bun run gen:llms`): each entry's `signature` is the literal declaration
 * parsed from the package's BUILT `.d.ts` with the TS compiler - a clean signature, never prose, never
 * truncated. So an agent that needs the precise shape of a type (`RateLimitStore`, `RouteSchema`, a
 * function signature) gets the authoritative source here and never has to read a `.d.ts` file.
 *
 * Lookup by `name` is exact (case-insensitive); `query` keyword-scores over the name (heavy) + the
 * signature/doc body; no args → a per-package index of the available type names.
 */

import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { countBodyHits, queryTermGroups, tokenize, tokenSetScore } from "./search-terms.ts"

export interface TypeEntry {
  readonly name: string
  readonly kind: "interface" | "type" | "class" | "function" | "enum" | "const"
  readonly package: string
  /** The literal declaration text from the `.d.ts` - a clean signature, no implementation. */
  readonly signature: string
  /** The declaration's JSDoc block, if any. */
  readonly doc?: string
}

export interface ScoredType extends TypeEntry {
  readonly score: number
}

interface PreparedType {
  readonly type: TypeEntry
  readonly nameTokens: ReadonlySet<string>
  readonly bodyLower: string
}

const preparedTypesCache = new WeakMap<readonly TypeEntry[], readonly PreparedType[]>()
const prepareTypes = (types: readonly TypeEntry[]): readonly PreparedType[] => {
  const cached = preparedTypesCache.get(types)
  if (cached !== undefined) return cached
  const prepared = types.map((type) => ({
    type,
    nameTokens: new Set(tokenize(type.name)),
    bodyLower: `${type.signature} ${type.doc ?? ""}`.toLowerCase(),
  }))
  preparedTypesCache.set(types, prepared)
  return prepared
}

/** Exact (case-insensitive) name lookup - returns every declaration with that name (a name can exist in
 * more than one package). */
export function lookupType(types: readonly TypeEntry[], name: string): TypeEntry[] {
  const wanted = name.trim().toLowerCase()
  return types.filter((t) => t.name.toLowerCase() === wanted)
}

/** Keyword-score types: a term in the name is worth far more than one in the signature/doc body. */
export function searchTypes(
  types: readonly TypeEntry[],
  query: string,
  limit: number,
): ScoredType[] {
  const terms = queryTermGroups(query)
  if (terms.length === 0) return []
  const scored: ScoredType[] = []
  for (const prepared of prepareTypes(types)) {
    const t = prepared.type
    let score = 0
    let nameTermMatches = 0
    for (const term of terms) {
      const nameScore = tokenSetScore(prepared.nameTokens, term)
      if (nameScore > 0) {
        nameTermMatches += 1
        score += 8 + nameScore * 4
      }
      score += countBodyHits(prepared.bodyLower, term, 4)
    }
    score += nameTermMatches * 4
    if (score > 0) scored.push({ ...t, score })
  }
  scored.sort((a, b) => b.score - a.score || codeUnitOrder(a.name, b.name))
  // Re-exports should fill spare slots only after each distinct declaration gets a chance.
  const seen = new Set<string>()
  const distinct: ScoredType[] = []
  const repeats: ScoredType[] = []
  for (const hit of scored) {
    if (seen.has(hit.signature)) repeats.push(hit)
    else {
      seen.add(hit.signature)
      distinct.push(hit)
      if (distinct.length === limit) return distinct
    }
  }
  return distinct.concat(repeats).slice(0, limit)
}

function renderEntry(t: TypeEntry): string {
  const head = `## ${t.name} - ${t.kind}, \`${t.package}\``
  const doc = t.doc ? `${t.doc}\n` : ""
  return `${head}\n\n\`\`\`ts\n${doc}${t.signature}\n\`\`\``
}

/**
 * Longest signature rendered whole in a SEARCH result.
 *
 * Search is "which symbol did I mean?", not "show me everything about it" - and the corpus is wildly
 * uneven: the median declaration is small, while `Server` alone is ~32,000 characters, five times the
 * next largest. One broad query that happened to match it returned the entire class for near-zero
 * value. Above this, a search result shows the head plus a member count and says how to get the rest;
 * an exact `name` lookup is never collapsed, because there the caller asked for that symbol.
 */
const SEARCH_SIGNATURE_MAX = 600

/** First sentence of the doc block, flattened to one line - enough to pick between candidates. */
function summarize(doc: string | undefined): string {
  if (doc === undefined) return ""
  const text = doc
    .replace(/\/\*\*|\*\/|^\s*\*/gm, " ")
    .replace(/\s+/g, " ")
    .trim()
  if (text === "") return ""
  const end = text.search(/\.\s|\.$/)
  const sentence = end === -1 ? text : text.slice(0, end + 1)
  return sentence.length > 200 ? `${sentence.slice(0, 197)}...` : sentence
}

/** Keep the declaration head; replace a long body with a member count. */
function collapseSignature(signature: string): string {
  const open = signature.indexOf("{")
  if (open === -1) return `${signature.slice(0, SEARCH_SIGNATURE_MAX)}…`
  const body = signature.slice(open)
  // Rough but honest: count top-level-looking member lines rather than parsing TypeScript here.
  const members = body.split("\n").filter((line) => /^\s{2,4}\S/.test(line)).length
  return `${signature.slice(0, open).trim()} { … ${members} members … }`
}

/** A search hit: enough to choose, not the whole declaration. */
function renderSearchHit(t: TypeEntry): string {
  const head = `## ${t.name} - ${t.kind}, \`${t.package}\``
  const summary = summarize(t.doc)
  const signature =
    t.signature.length <= SEARCH_SIGNATURE_MAX ? t.signature : collapseSignature(t.signature)
  const note =
    t.signature.length <= SEARCH_SIGNATURE_MAX
      ? ""
      : `\n_Collapsed (${t.signature.length} chars). Call \`nifra_types({ name: "${t.name}" })\` for the full declaration._`
  return `${head}\n${summary ? `\n${summary}\n` : ""}\n\`\`\`ts\n${signature}\n\`\`\`${note}`
}

/**
 * Render the tool result. `name` → the exact declaration(s); else `query` → the top matches; else a
 * per-package index of type names. The signatures are authoritative (generated from the built `.d.ts`),
 * so this is the complete answer - there is no need to read a `.d.ts` file.
 */
export function renderTypesResult(
  types: readonly TypeEntry[],
  name: string | undefined,
  query: string | undefined,
  limit: number,
  full = false,
): string {
  if (name !== undefined && name.trim() !== "") {
    const hits = lookupType(types, name)
    if (hits.length === 0) {
      return `No exported type named ${JSON.stringify(name)} in @nifrajs/*. Call nifra_types with a \`query\` (e.g. "rate limit") or no args for the per-package index of names.`
    }
    return hits.map(renderEntry).join("\n\n---\n\n")
  }
  if (query !== undefined && query.trim() !== "") {
    const matches = searchTypes(types, query, limit)
    if (matches.length === 0) {
      return `No types matched ${JSON.stringify(query)}. Try a broader term, pass an exact \`name\`, or call with no args for the index.`
    }
    // Search results are collapsed by default; `full` opts back into whole declarations.
    return matches.map(full ? renderEntry : renderSearchHit).join("\n\n---\n\n")
  }
  const byPkg = new Map<string, string[]>()
  for (const t of types) {
    const list = byPkg.get(t.package) ?? []
    list.push(t.name)
    byPkg.set(t.package, list)
  }
  const index = [...byPkg.entries()]
    .sort(([a], [b]) => codeUnitOrder(a, b))
    .map(([pkg, names]) => `- **${pkg}**: ${names.sort().join(", ")}`)
    .join("\n")
  return `# nifra types - index (${types.length} exported symbols; pass \`name\` for the exact declaration, or \`query\` to search)\n\nSignatures are generated from the built \`.d.ts\` - authoritative + complete. Use this instead of reading any \`.d.ts\` file.\n\n${index}`
}

/** Load the bundled type corpus (`docs/types.json`), resolved relative to this module so it works from
 * `src/` (dev) and `dist/` (published) alike. */
let typesCorpusPromise: Promise<TypeEntry[] | undefined> | undefined

/** The published corpus is immutable, so keep one loaded array and its derived search fields. */
export function loadTypesCorpus(): Promise<TypeEntry[] | undefined> {
  typesCorpusPromise ??= (async () => {
    const url = new URL("../docs/types.json", import.meta.url)
    try {
      const text = await Bun.file(url).text()
      if (text.length === 0) return undefined
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
      const parsed = JSON.parse(text) as TypeEntry[]
      return Array.isArray(parsed) && parsed.length > 0 ? parsed : undefined
    } catch {
      return undefined
    }
  })()
  return typesCorpusPromise
}
