/**
 * `@nifrajs/web-blood/contracts` — `@nifrajs/schema` (JSON Schema) to Blood struct/enum codegen.
 *
 * Emits deterministic Anomaly Blood (`v0.0.23+`) definitions (`@derive(std.Json, Eq)`,
 * qualified `std.*` paths, zero `import` headers, and optional `where` refinements) so
 * `nifra check` + `blood --json check` catch backend-to-Blood-UI drift at compile time.
 */

import type { JsonSchemaNode, RouteContractInput, SchemaInput } from "@nifrajs/web-rust/contracts"

export type { JsonSchemaNode, RouteContractInput, SchemaInput }

export interface BloodSchemaNode
  extends Omit<
    JsonSchemaNode,
    "properties" | "items" | "anyOf" | "oneOf" | "additionalProperties"
  > {
  readonly properties?: Readonly<Record<string, BloodSchemaNode>>
  readonly items?: BloodSchemaNode
  readonly anyOf?: readonly BloodSchemaNode[]
  readonly oneOf?: readonly BloodSchemaNode[]
  readonly additionalProperties?: boolean | BloodSchemaNode | undefined
  readonly minimum?: number
  readonly maximum?: number
  readonly minLength?: number
  readonly maxLength?: number
}

export type BloodSchemaInput = BloodSchemaNode | { readonly jsonSchema: BloodSchemaNode }

export interface BloodRouteContractInput {
  readonly routeId: string
  readonly loader?: BloodSchemaInput
  readonly action?: BloodSchemaInput
  readonly params?: BloodSchemaInput
  readonly search?: BloodSchemaInput
}

// Spellings from Blood 0.0.23 `compiler/syntax/parse/token/kinds.blood`.
const BLOOD_KEYWORDS = new Set([
  "_",
  "all",
  "as",
  "assert",
  "break",
  "bundle",
  "buf",
  "catch",
  "const",
  "continue",
  "copy",
  "default",
  "defer",
  "dyn",
  "else",
  "enum",
  "errdefer",
  "ensures",
  "extern",
  "fail",
  "fails",
  "false",
  "fn",
  "for",
  "fork",
  "from",
  "if",
  "impl",
  "in",
  "is",
  "layer",
  "let",
  "linear",
  "loop",
  "match",
  "move",
  "mut",
  "namespace",
  "needs",
  "priv",
  "prop",
  "provide",
  "pub",
  "quote",
  "race",
  "race_ok",
  "recur",
  "region",
  "requires",
  "return",
  "scope",
  "Self",
  "self",
  "service",
  "shareable",
  "simd",
  "String",
  "struct",
  "Substring",
  "test",
  "trait",
  "true",
  "try",
  "type",
  "view",
  "where",
  "while",
  "with_timeout",
])

/** Names Blood binds without an import; a type that reuses one breaks its derives. */
const BLOOD_PRELUDE = new Set(
  "Box Channel Clone Copy Default Drop Eq Hash Iterator Map NotFound Option Ord Ordering Result Set Shared Show Vec".split(
    " ",
  ),
)

function unwrapBloodSchema(input: BloodSchemaInput): BloodSchemaNode {
  if ("jsonSchema" in input) {
    return input.jsonSchema
  }
  return input
}

function pascalName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
}

function snakeName(name: string): string {
  let snake = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .toLowerCase()
  while (snake.startsWith("_")) snake = snake.slice(1)
  while (snake.endsWith("_")) snake = snake.slice(0, -1)
  return snake.length === 0 ? "field" : snake
}

function bloodStringLiteral(value: string): string {
  let out = '"'
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code === 0x5c) out += "\\\\"
    else if (code === 0x22) out += '\\"'
    else if (code === 0x0a) out += "\\n"
    else if (code === 0x0d) out += "\\r"
    else if (code === 0x09) out += "\\t"
    // `$` starts interpolation in a Blood string, and doubles to stay literal.
    else if (code === 0x24) out += "$$"
    else if (code < 0x20 || code === 0x7f) out += `\\u{${code.toString(16)}}`
    else out += value[i]!
  }
  out += '"'
  return out
}

function safeBloodIdent(raw: string): { readonly ident: string; readonly needsRename: boolean } {
  let snake = snakeName(raw)
  if (snake.charCodeAt(0) >= 48 && snake.charCodeAt(0) <= 57) {
    snake = `_${snake}`
  }
  if (BLOOD_KEYWORDS.has(snake)) {
    return { ident: `${snake}_`, needsRename: true }
  }
  return { ident: snake, needsRename: snake !== raw }
}

const MAX_SCHEMA_DEPTH = 64

/** Blood has no bare type alias: `type` takes a `where` rule. */
function aliasOf(name: string, type: string): string {
  return `pub type ${name} = ${type} where true`
}

class BloodCodegenCtx {
  readonly defs: string[] = []
  private readonly emittedNames = new Set<string>()
  private readonly activeSchemas = new Set<object>()

  reserveName(base: string): string {
    return this.uniqueName(base)
  }

  /**
   * `wrapped` marks a type that lands inside `Option`, `Vec` or `Map`. Blood derives neither `Json`
   * nor `Eq` for a refined type or `()` there.
   */
  emitType(
    schema: BloodSchemaNode,
    hintName: string,
    reservedName?: string,
    depth = 0,
    wrapped = false,
  ): string {
    if (depth > MAX_SCHEMA_DEPTH || this.activeSchemas.has(schema)) {
      return "std.json.Value"
    }
    this.activeSchemas.add(schema)
    try {
      return this.emitTypeInner(schema, hintName, reservedName, depth, wrapped)
    } finally {
      this.activeSchemas.delete(schema)
    }
  }

  private emitTypeInner(
    schema: BloodSchemaNode,
    hintName: string,
    reservedName: string | undefined,
    depth: number,
    wrapped: boolean,
  ): string {
    const variants = schema.anyOf ?? schema.oneOf
    if (variants !== undefined && variants.length > 0) {
      const nonNull = variants.filter((v) => v.type !== "null" && v.const !== null)
      const hasNull = nonNull.length < variants.length
      if (nonNull.length === 1) {
        const inner = this.emitType(
          nonNull[0]!,
          hintName,
          hasNull ? undefined : reservedName,
          depth + 1,
          wrapped || hasNull,
        )
        return hasNull ? `Option<${inner}>` : inner
      }
      const stringConsts = nonNull
        .map((v) => (typeof v.const === "string" ? v.const : null))
        .filter((v): v is string => v !== null)
      if (stringConsts.length === nonNull.length && stringConsts.length > 0) {
        const enumName = this.emitStringEnum(
          hintName,
          stringConsts,
          hasNull ? undefined : reservedName,
        )
        return hasNull ? `Option<${enumName}>` : enumName
      }
      return "std.json.Value"
    }

    if (schema.enum !== undefined && schema.enum.length > 0) {
      const strs = schema.enum.filter((v): v is string => typeof v === "string")
      if (strs.length === schema.enum.length) {
        return this.emitStringEnum(hintName, strs, reservedName)
      }
      return "std.json.Value"
    }

    if (typeof schema.const === "string") {
      return "str"
    }

    if (Array.isArray(schema.type)) {
      const nonNull = schema.type.filter((t) => t !== "null")
      const hasNull = nonNull.length < schema.type.length
      const base =
        nonNull.length === 1
          ? this.emitType(
              { ...schema, type: nonNull[0]! },
              hintName,
              hasNull ? undefined : reservedName,
              depth + 1,
              wrapped || hasNull,
            )
          : "std.json.Value"
      return hasNull ? `Option<${base}>` : base
    }

    switch (schema.type) {
      case "string":
        return "str"
      case "integer":
        return wrapped ? "i64" : this.maybeRefinedInt(schema, hintName, reservedName)
      case "number":
        return "f64"
      case "boolean":
        return "bool"
      case "null":
        return wrapped ? "std.json.Value" : "()"
      case "array": {
        const itemTy = schema.items
          ? this.emitType(schema.items, `${hintName}Item`, undefined, depth + 1, true)
          : "std.json.Value"
        return `Vec<${itemTy}>`
      }
      case "object": {
        if (schema.properties !== undefined) {
          return this.emitStruct(hintName, schema, reservedName, depth)
        }
        if (
          typeof schema.additionalProperties === "object" &&
          schema.additionalProperties !== null
        ) {
          const valTy = this.emitType(
            schema.additionalProperties,
            `${hintName}Value`,
            undefined,
            depth + 1,
            true,
          )
          return `Map<str, ${valTy}>`
        }
        return "Map<str, std.json.Value>"
      }
      default:
        return "std.json.Value"
    }
  }

  private maybeRefinedInt(
    schema: BloodSchemaNode,
    hintName: string,
    reservedName?: string,
  ): string {
    const clauses: string[] = []
    if (typeof schema.minimum === "number" && Number.isSafeInteger(schema.minimum)) {
      clauses.push(`self >= ${schema.minimum}`)
    }
    if (typeof schema.maximum === "number" && Number.isSafeInteger(schema.maximum)) {
      clauses.push(`self <= ${schema.maximum}`)
    }
    if (clauses.length === 0) return "i64"
    const name = reservedName ?? this.uniqueName(hintName)
    this.defs.push(`pub type ${name} = i64 where ${clauses.join(" && ")}`)
    return name
  }

  private uniqueName(base: string): string {
    let pascal = pascalName(base) || "Contract"
    if (pascal.charCodeAt(0) >= 48 && pascal.charCodeAt(0) <= 57) {
      pascal = `T${pascal}`
    }
    if (BLOOD_KEYWORDS.has(pascal) || BLOOD_PRELUDE.has(pascal)) {
      pascal = `${pascal}Type`
    }
    if (!this.emittedNames.has(pascal)) {
      this.emittedNames.add(pascal)
      return pascal
    }
    let idx = 2
    while (this.emittedNames.has(`${pascal}${idx}`)) idx++
    const next = `${pascal}${idx}`
    this.emittedNames.add(next)
    return next
  }

  private emitStringEnum(
    hintName: string,
    values: readonly string[],
    reservedName?: string,
  ): string {
    const name = reservedName ?? this.uniqueName(hintName)
    const usedVariants = new Set<string>()
    const lines = ["@derive(std.Json, Eq)", `pub enum ${name} {`]
    for (const v of new Set(values)) {
      let base = pascalName(v) || "Value"
      if (base.charCodeAt(0) >= 48 && base.charCodeAt(0) <= 57) {
        base = `V${base}`
      }
      if (BLOOD_KEYWORDS.has(base)) base = `${base}Value`
      let variant = base
      let idx = 2
      while (usedVariants.has(variant)) {
        variant = `${base}${idx++}`
      }
      usedVariants.add(variant)
      if (variant !== v) {
        lines.push(`  @std.Json(rename: ${bloodStringLiteral(v)})`)
      }
      lines.push(`  ${variant},`)
    }
    lines.push("}")
    this.defs.push(lines.join("\n"))
    return name
  }

  private emitStruct(
    hintName: string,
    schema: BloodSchemaNode,
    reservedName?: string,
    depth = 0,
  ): string {
    const name = reservedName ?? this.uniqueName(hintName)
    const required = new Set(schema.required ?? [])
    const props = schema.properties ?? {}
    const keys = Object.keys(props).sort()
    const usedFields = new Set<string>()

    const lines = ["@derive(std.Json, Eq)", `pub struct ${name} {`]
    for (const key of keys) {
      const propSchema = props[key]!
      const baseIdent = safeBloodIdent(key)
      let ident = baseIdent.ident
      let needsRename = baseIdent.needsRename
      if (usedFields.has(ident)) {
        let idx = 2
        while (usedFields.has(`${ident}_${idx}`)) idx++
        ident = `${ident}_${idx}`
        needsRename = true
      }
      usedFields.add(ident)
      const isReq = required.has(key)
      const rawTy = this.emitType(
        propSchema,
        `${name}${pascalName(key)}`,
        undefined,
        depth + 1,
        !isReq,
      )
      const fieldTy = isReq || rawTy.startsWith("Option<") ? rawTy : `Option<${rawTy}>`
      if (needsRename) {
        lines.push(`  @std.Json(rename: ${bloodStringLiteral(key)})`)
      }
      lines.push(`  pub ${ident}: ${fieldTy},`)
    }
    lines.push("}")
    this.defs.push(lines.join("\n"))
    return name
  }
}

/** Generates a Blood `@derive(std.Json, Eq)` struct/enum/type definition for a single schema. */
export function schemaToBlood(name: string, input: BloodSchemaInput): string {
  const ctx = new BloodCodegenCtx()
  const schema = unwrapBloodSchema(input)
  const rootName = ctx.reserveName(name)
  const ty = ctx.emitType(schema, rootName, rootName)
  const parts = [...ctx.defs]
  if (ty !== rootName) {
    parts.push(aliasOf(rootName, ty))
  }
  return parts.join("\n\n")
}

/** Generates a complete `.nifra/blood-contracts/contracts.blood` module for a set of Nifra routes. */
export function generateBloodRouteContracts(routes: readonly BloodRouteContractInput[]): string {
  const ctx = new BloodCodegenCtx()
  const aliases: string[] = []

  const sorted = [...routes].sort((a, b) =>
    a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : 0,
  )
  for (const route of sorted) {
    const prefix = pascalName(route.routeId) || "Route"
    const pairs: ReadonlyArray<readonly [string, BloodSchemaInput | undefined]> = [
      [`${prefix}LoaderData`, route.loader],
      [`${prefix}ActionData`, route.action],
      [`${prefix}Params`, route.params],
      [`${prefix}Search`, route.search],
    ]
    for (const [typeName, schema] of pairs) {
      if (schema === undefined) continue
      const rootName = ctx.reserveName(typeName)
      const resolved = ctx.emitType(unwrapBloodSchema(schema), rootName, rootName)
      if (resolved !== rootName) {
        aliases.push(aliasOf(rootName, resolved))
      }
    }
  }

  return [
    "// @generated by @nifrajs/web-blood/contracts - do not edit by hand.",
    "// Verified by `nifra check` + `blood --json check` to prevent TS-to-Blood contract drift.",
    "// Blood has no import headers; prelude types resolve bare and std.* paths stay qualified.",
    "",
    ...ctx.defs,
    ...(aliases.length > 0 ? ["", ...aliases] : []),
    "",
  ].join("\n")
}
