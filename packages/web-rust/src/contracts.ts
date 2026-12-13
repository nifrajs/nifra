/**
 * `@nifrajs/web-rust/contracts` — `@nifrajs/schema` (JSON Schema) to Rust `serde` struct codegen.
 *
 * Emits deterministic Rust types for route `loader`, `action`, `params`, and `search` contracts so
 * `nifra check` + `cargo check` catch backend-to-Rust-UI drift at compile time.
 */

export interface JsonSchemaNode {
  readonly type?: string | readonly string[]
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>
  readonly required?: readonly string[]
  readonly items?: JsonSchemaNode
  readonly enum?: readonly unknown[]
  readonly const?: unknown
  readonly anyOf?: readonly JsonSchemaNode[]
  readonly oneOf?: readonly JsonSchemaNode[]
  readonly additionalProperties?: boolean | JsonSchemaNode | undefined
  readonly description?: string
}

/** Accepts either a raw JSON Schema object or a `@nifrajs/schema` wrapper carrying `.jsonSchema`. */
export type SchemaInput = JsonSchemaNode | { readonly jsonSchema: JsonSchemaNode }

export interface RouteContractInput {
  readonly routeId: string
  readonly loader?: SchemaInput
  readonly action?: SchemaInput
  readonly params?: SchemaInput
  readonly search?: SchemaInput
}

const RUST_KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "const",
  "continue",
  "crate",
  "dyn",
  "else",
  "enum",
  "extern",
  "false",
  "fn",
  "for",
  "if",
  "impl",
  "in",
  "let",
  "loop",
  "match",
  "mod",
  "move",
  "mut",
  "pub",
  "ref",
  "return",
  "self",
  "Self",
  "static",
  "struct",
  "super",
  "trait",
  "true",
  "type",
  "unsafe",
  "use",
  "where",
  "while",
])

function unwrapSchema(input: SchemaInput): JsonSchemaNode {
  if ("jsonSchema" in input) {
    return input.jsonSchema
  }
  return input
}

function toPascalCase(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
}

function toSnakeCase(name: string): string {
  const snake = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase()
  return snake.length === 0 ? "field" : snake
}

function safeRustIdent(raw: string): { readonly ident: string; readonly needsRename: boolean } {
  const snake = toSnakeCase(raw)
  const ident = RUST_KEYWORDS.has(snake) ? `r#${snake}` : snake
  return { ident, needsRename: snake !== raw }
}

class CodegenCtx {
  readonly defs: string[] = []
  private readonly emittedNames = new Set<string>()

  emitType(schema: JsonSchemaNode, hintName: string): string {
    // Handle `anyOf` / `oneOf` nullable (`T | null`) or string literal unions.
    const variants = schema.anyOf ?? schema.oneOf
    if (variants !== undefined && variants.length > 0) {
      const nonNull = variants.filter((v) => v.type !== "null" && v.const !== null)
      const hasNull = nonNull.length < variants.length
      if (nonNull.length === 1) {
        const inner = this.emitType(nonNull[0]!, hintName)
        return hasNull ? `Option<${inner}>` : inner
      }
      const stringConsts = nonNull
        .map((v) => (typeof v.const === "string" ? v.const : null))
        .filter((v): v is string => v !== null)
      if (stringConsts.length === nonNull.length && stringConsts.length > 0) {
        const enumName = this.emitStringEnum(hintName, stringConsts)
        return hasNull ? `Option<${enumName}>` : enumName
      }
      return "serde_json::Value"
    }

    // String literal `enum: ["a", "b"]`
    if (schema.enum !== undefined && schema.enum.length > 0) {
      const strs = schema.enum.filter((v): v is string => typeof v === "string")
      if (strs.length === schema.enum.length) {
        return this.emitStringEnum(hintName, strs)
      }
      return "serde_json::Value"
    }

    if (typeof schema.const === "string") {
      return "String"
    }

    // Handle array type like `["string", "null"]`
    if (Array.isArray(schema.type)) {
      const nonNull = schema.type.filter((t) => t !== "null")
      const hasNull = nonNull.length < schema.type.length
      const base =
        nonNull.length === 1
          ? this.emitType({ ...schema, type: nonNull[0]! }, hintName)
          : "serde_json::Value"
      return hasNull ? `Option<${base}>` : base
    }

    switch (schema.type) {
      case "string":
        return "String"
      case "integer":
        return "i64"
      case "number":
        return "f64"
      case "boolean":
        return "bool"
      case "null":
        return "()"
      case "array": {
        const itemTy = schema.items
          ? this.emitType(schema.items, `${hintName}Item`)
          : "serde_json::Value"
        return `Vec<${itemTy}>`
      }
      case "object": {
        if (schema.properties !== undefined) {
          return this.emitStruct(hintName, schema)
        }
        if (
          typeof schema.additionalProperties === "object" &&
          schema.additionalProperties !== null
        ) {
          const valTy = this.emitType(schema.additionalProperties, `${hintName}Value`)
          return `std::collections::BTreeMap<String, ${valTy}>`
        }
        return "std::collections::BTreeMap<String, serde_json::Value>"
      }
      default:
        return "serde_json::Value"
    }
  }

  private uniqueName(base: string): string {
    const pascal = toPascalCase(base) || "Contract"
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

  private emitStringEnum(hintName: string, values: readonly string[]): string {
    const name = this.uniqueName(hintName)
    const lines = [
      "#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]",
      `pub enum ${name} {`,
    ]
    for (const v of values) {
      const variant = toPascalCase(v) || "Value"
      if (variant !== v) {
        lines.push(`    #[serde(rename = ${JSON.stringify(v)})]`)
      }
      lines.push(`    ${variant},`)
    }
    lines.push("}")
    this.defs.push(lines.join("\n"))
    return name
  }

  private emitStruct(hintName: string, schema: JsonSchemaNode): string {
    const name = this.uniqueName(hintName)
    const required = new Set(schema.required ?? [])
    const props = schema.properties ?? {}
    const keys = Object.keys(props).sort()

    const lines = [
      "#[derive(Debug, Clone, PartialEq, serde::Deserialize, serde::Serialize)]",
      `pub struct ${name} {`,
    ]
    for (const key of keys) {
      const propSchema = props[key]!
      const { ident, needsRename } = safeRustIdent(key)
      const isReq = required.has(key)
      const rawTy = this.emitType(propSchema, `${name}${toPascalCase(key)}`)
      const fieldTy = isReq || rawTy.startsWith("Option<") ? rawTy : `Option<${rawTy}>`
      if (needsRename) {
        lines.push(`    #[serde(rename = ${JSON.stringify(key)})]`)
      }
      if (!isReq) {
        lines.push("    #[serde(default)]")
      }
      lines.push(`    pub ${ident}: ${fieldTy},`)
    }
    lines.push("}")
    this.defs.push(lines.join("\n"))
    return name
  }
}

/** Generates a Rust `serde` struct/type definition for a single schema. */
export function schemaToRust(name: string, input: SchemaInput): string {
  const ctx = new CodegenCtx()
  const schema = unwrapSchema(input)
  const ty = ctx.emitType(schema, name)
  if (ctx.defs.length === 0) {
    return `pub type ${toPascalCase(name)} = ${ty};`
  }
  return ctx.defs.join("\n\n")
}

/** Generates a complete `.nifra/rust-contracts/mod.rs` module for a set of Nifra routes. */
export function generateRouteContracts(routes: readonly RouteContractInput[]): string {
  const ctx = new CodegenCtx()
  const aliases: string[] = []

  const sorted = [...routes].sort((a, b) => a.routeId.localeCompare(b.routeId))
  for (const route of sorted) {
    const prefix = toPascalCase(route.routeId) || "Route"
    const pairs: ReadonlyArray<readonly [string, SchemaInput | undefined]> = [
      [`${prefix}LoaderData`, route.loader],
      [`${prefix}ActionData`, route.action],
      [`${prefix}Params`, route.params],
      [`${prefix}Search`, route.search],
    ]
    for (const [typeName, schema] of pairs) {
      if (schema === undefined) continue
      const before = ctx.defs.length
      const resolved = ctx.emitType(unwrapSchema(schema), typeName)
      if (ctx.defs.length === before) {
        aliases.push(`pub type ${typeName} = ${resolved};`)
      }
    }
  }

  return [
    "// @generated by @nifrajs/web-rust/contracts — do not edit by hand.",
    "// Verified by `nifra check` to prevent TypeScript-to-Rust contract drift.",
    "#![allow(dead_code, clippy::all)]",
    "",
    ...ctx.defs,
    ...(aliases.length > 0 ? ["", ...aliases] : []),
    "",
  ].join("\n")
}
