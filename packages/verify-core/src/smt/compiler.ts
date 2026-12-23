/**
 * Domain types and TypeScript AST -> SMT-LIB2 compiler for `@nifrajs/verify`.
 *
 * Lowers pure TypeScript functions (guards, preconditions, handlers, postconditions) written in
 * the `"use nifra-verified"` subset into SMT-LIB2 declarations and assertions.
 */

import ts from "typescript"

export type DomainType =
  | { readonly kind: "bool" }
  | { readonly kind: "int"; readonly min?: number; readonly max?: number }
  | { readonly kind: "real"; readonly min?: number; readonly max?: number }
  | { readonly kind: "string"; readonly nonEmpty?: boolean }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "object"; readonly fields: Readonly<Record<string, DomainType>> }

/** Ergonomic builders for symbolic verification domains. */
export const v = {
  bool: (): DomainType => Object.freeze({ kind: "bool" }),
  int: (bounds?: { readonly min?: number; readonly max?: number }): DomainType =>
    Object.freeze({
      kind: "int",
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(bounds?.min === undefined ? {} : { min: bounds.min }),
      ...(bounds?.max === undefined ? {} : { max: bounds.max }),
    }),
  real: (bounds?: { readonly min?: number; readonly max?: number }): DomainType =>
    Object.freeze({
      kind: "real",
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(bounds?.min === undefined ? {} : { min: bounds.min }),
      ...(bounds?.max === undefined ? {} : { max: bounds.max }),
    }),
  string: (opts?: { readonly nonEmpty?: boolean }): DomainType =>
    Object.freeze({
      kind: "string",
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(opts?.nonEmpty === true ? { nonEmpty: true } : {}),
    }),
  enum: <const T extends readonly [string, ...string[]]>(...values: T): DomainType =>
    Object.freeze({ kind: "enum", values: Object.freeze([...values]) }),
  object: (fields: Readonly<Record<string, DomainType>>): DomainType =>
    Object.freeze({ kind: "object", fields: Object.freeze({ ...fields }) }),
} as const

export type SmtSort = "bool" | "number" | "string"

export type SmtValue =
  | {
      readonly kind: "expr"
      readonly smt: string
      readonly real?: true
      /** The JavaScript type of the value; absent where a caller supplied the symbol. */
      readonly sort?: SmtSort
    }
  | { readonly kind: "record"; readonly fields: Readonly<Record<string, SmtValue>> }

export interface FlattenedDomain {
  readonly declarations: readonly string[]
  readonly constraints: readonly string[]
  readonly env: ReadonlyMap<string, SmtValue>
  readonly symbolToPath: ReadonlyMap<string, string>
}

/** SMT-LIB reads `\\u{…}` as an escape, so a backslash and anything unprintable go in as one. */
export function escapeSmtString(value: string): string {
  const escaped = value.replace(
    /[^\x20-\x5b\x5d-\x7e]/g,
    (c) => `\\u{${c.charCodeAt(0).toString(16)}}`,
  )
  return `"${escaped.replaceAll('"', '""')}"`
}

/** A non-negative number as SMT-LIB writes it, which has no exponent form. */
function smtDecimal(text: string): string {
  if (!/^\d+(\.\d+)?(e[+-]\d+)?$/.test(text))
    throw new Error(`SMT compiler: unsupported number "${text}"`)
  const [mantissa = "", exponent] = text.split("e")
  if (exponent === undefined) return mantissa
  const [whole = "", fraction = ""] = mantissa.split(".")
  const digits = whole + fraction
  const point = whole.length + Number(exponent)
  if (point <= 0) return `0.${"0".repeat(-point)}${digits}`
  if (point >= digits.length) return digits + "0".repeat(point - digits.length)
  return `${digits.slice(0, point)}.${digits.slice(point)}`
}

/** The double's exact value: past 2^53 its shortest spelling names a different integer. */
function smtMagnitude(n: number): string {
  return Number.isInteger(n) ? BigInt(n).toString() : smtDecimal(String(n))
}

function formatNumber(n: number): string {
  return n < 0 ? `(- ${smtMagnitude(-n)})` : smtMagnitude(n)
}

const VALID_SMT_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

function assertValidSmtIdent(name: string): void {
  if (!VALID_SMT_IDENT.test(name)) {
    throw new Error(`SMT compiler: invalid symbolic identifier "${name}"`)
  }
}

function flattenType(
  symPrefix: string,
  pathPrefix: string,
  type: DomainType,
  declarations: string[],
  constraints: string[],
  symbolToPath: Map<string, string>,
): SmtValue {
  assertValidSmtIdent(symPrefix)
  if (type.kind === "object") {
    const fields: Record<string, SmtValue> = {}
    for (const [field, fieldType] of Object.entries(type.fields)) {
      assertValidSmtIdent(field)
      fields[field] = flattenType(
        `${symPrefix}__${field}`,
        `${pathPrefix}.${field}`,
        fieldType,
        declarations,
        constraints,
        symbolToPath,
      )
    }
    return { kind: "record", fields }
  }

  symbolToPath.set(symPrefix, pathPrefix)

  if (type.kind === "bool") {
    declarations.push(`(declare-const ${symPrefix} Bool)`)
    return { kind: "expr", smt: symPrefix, sort: "bool" }
  }
  if (type.kind === "int" || type.kind === "real") {
    const sort = type.kind === "int" ? "Int" : "Real"
    declarations.push(`(declare-const ${symPrefix} ${sort})`)
    // A JavaScript number is an exact integer only in the safe range, so an int domain stays in it.
    const min = type.min ?? (type.kind === "int" ? Number.MIN_SAFE_INTEGER : undefined)
    const max = type.max ?? (type.kind === "int" ? Number.MAX_SAFE_INTEGER : undefined)
    if (min !== undefined) constraints.push(`(assert (>= ${symPrefix} ${formatNumber(min)}))`)
    if (max !== undefined) constraints.push(`(assert (<= ${symPrefix} ${formatNumber(max)}))`)
    return type.kind === "real"
      ? { kind: "expr", smt: symPrefix, real: true, sort: "number" }
      : { kind: "expr", smt: symPrefix, sort: "number" }
  }
  if (type.kind === "string") {
    declarations.push(`(declare-const ${symPrefix} String)`)
    if (type.nonEmpty === true) constraints.push(`(assert (> (str.len ${symPrefix}) 0))`)
    return { kind: "expr", smt: symPrefix, sort: "string" }
  }
  // enum -> String constrained to the finite set of literal values
  declarations.push(`(declare-const ${symPrefix} String)`)
  if (type.values.length === 1) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    constraints.push(`(assert (= ${symPrefix} ${escapeSmtString(type.values[0] as string)}))`)
  } else {
    const disjuncts = type.values.map((val) => `(= ${symPrefix} ${escapeSmtString(val)})`).join(" ")
    constraints.push(`(assert (or ${disjuncts}))`)
  }
  return { kind: "expr", smt: symPrefix, sort: "string" }
}

/** Flatten a named map of symbolic inputs into SMT-LIB2 declarations and domain constraints. */
export function flattenDomain(domain: Readonly<Record<string, DomainType>>): FlattenedDomain {
  const declarations: string[] = []
  const constraints: string[] = []
  const env = new Map<string, SmtValue>()
  const symbolToPath = new Map<string, string>()

  for (const [name, type] of Object.entries(domain)) {
    env.set(name, flattenType(name, name, type, declarations, constraints, symbolToPath))
  }

  return Object.freeze({
    declarations: Object.freeze(declarations),
    constraints: Object.freeze(constraints),
    env,
    symbolToPath,
  })
}

function expectExpr(value: SmtValue, context: string): string {
  if (value.kind !== "expr") {
    throw new Error(`SMT compiler: expected scalar expression for ${context}, got record`)
  }
  return value.smt
}

function mergeIte(cond: string, thenVal: SmtValue, elseVal: SmtValue): SmtValue {
  if (thenVal.kind === "expr" && elseVal.kind === "expr") {
    if (thenVal.smt === elseVal.smt) return thenVal
    // The solver would coerce a boolean branch to a number, which `===` in JavaScript does not.
    if (thenVal.sort !== undefined && elseVal.sort !== undefined && thenVal.sort !== elseVal.sort)
      throw new Error("SMT compiler: branches of different types are not modelled")
    const smt = `(ite ${cond} ${thenVal.smt} ${elseVal.smt})`
    const sort = thenVal.sort ?? elseVal.sort
    return {
      kind: "expr",
      smt,
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(thenVal.real || elseVal.real ? { real: true as const } : {}),
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: as above.
      ...(sort === undefined ? {} : { sort }),
    }
  }
  if (thenVal.kind === "record" && elseVal.kind === "record") {
    const keys = new Set([...Object.keys(thenVal.fields), ...Object.keys(elseVal.fields)])
    const fields: Record<string, SmtValue> = {}
    for (const key of keys) {
      const a = thenVal.fields[key]
      const b = elseVal.fields[key]
      if (a === undefined || b === undefined) {
        throw new Error(
          `SMT compiler: mismatched record field "${key}" across conditional branches`,
        )
      }
      fields[key] = mergeIte(cond, a, b)
    }
    return { kind: "record", fields }
  }
  throw new Error("SMT compiler: incompatible branch types (scalar vs record)")
}

/**
 * What compiling one function collects: `safety` holds what the region being compiled needs so that
 * its arithmetic is exact, because Z3's integers do not round where JavaScript numbers do. A region
 * that runs conditionally collects its own, and adds it under that condition.
 */
interface Compilation {
  safety: string[]
  nextShared: number
}

const SAFE_INTEGER = String(Number.MAX_SAFE_INTEGER)

const allOf = (conditions: readonly string[]): string => {
  if (conditions.length === 0) return "true"
  return conditions.length === 1 ? conditions.join("") : `(and ${conditions.join(" ")})`
}

/** Compile a region apart from its surroundings, returning what it alone needs. */
function region<T>(compilation: Compilation, compile: () => T): { value: T; needs: string } {
  const outer = compilation.safety
  const own: string[] = []
  compilation.safety = own
  try {
    return { value: compile(), needs: allOf(own) }
  } finally {
    compilation.safety = outer
  }
}

/** Record that `cond` picks which of two regions runs. */
function requireBranch(compilation: Compilation, cond: string, then: string, other: string): void {
  if (then !== "true" || other !== "true") compilation.safety.push(`(ite ${cond} ${then} ${other})`)
}

function arithmetic(
  operator: "+" | "-" | "*",
  left: SmtValue,
  right: SmtValue,
  compilation: Compilation,
): SmtValue {
  if (left.kind !== "expr" || right.kind !== "expr")
    throw new Error("SMT compiler: arithmetic needs scalar operands")
  if (left.real || right.real)
    throw new Error(
      "SMT compiler: arithmetic on real numbers is not modelled - floating point rounds; compare reals, or use integers",
    )
  const smt = `(${operator} ${left.smt} ${right.smt})`
  compilation.safety.push(`(<= (- ${SAFE_INTEGER}) ${smt} ${SAFE_INTEGER})`)
  return { kind: "expr", smt, sort: "number" }
}

const bool = (smt: string): SmtValue => ({ kind: "expr", smt, sort: "bool" })

/** `===` between values of two JavaScript types is false; the solver would coerce instead. */
export function strictEquals(left: SmtValue, right: SmtValue): string {
  if (left.kind !== "expr" || right.kind !== "expr")
    throw new Error("SMT compiler: `===` needs scalar operands")
  if (left.sort !== undefined && right.sort !== undefined && left.sort !== right.sort)
    return "false"
  return `(= ${left.smt} ${right.smt})`
}

function compileExpression(
  expr: ts.Expression,
  env: ReadonlyMap<string, SmtValue>,
  compilation: Compilation,
): SmtValue {
  if (ts.isParenthesizedExpression(expr)) {
    return compileExpression(expr.expression, env, compilation)
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return bool("true")
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return bool("false")
  if (ts.isNumericLiteral(expr)) {
    const smt = smtMagnitude(Number(expr.text))
    return smt.includes(".")
      ? { kind: "expr", smt, real: true, sort: "number" }
      : { kind: "expr", smt, sort: "number" }
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return { kind: "expr", smt: escapeSmtString(expr.text), sort: "string" }
  }
  if (ts.isIdentifier(expr)) {
    const bound = env.get(expr.text)
    if (bound === undefined) {
      throw new Error(`SMT compiler: unbound identifier "${expr.text}"`)
    }
    return bound
  }
  if (ts.isPropertyAccessExpression(expr)) {
    const obj = compileExpression(expr.expression, env, compilation)
    if (obj.kind !== "record") {
      throw new Error(`SMT compiler: cannot access property ".${expr.name.text}" on scalar value`)
    }
    const field = obj.fields[expr.name.text]
    if (field === undefined) {
      throw new Error(`SMT compiler: unknown field ".${expr.name.text}"`)
    }
    return field
  }
  if (ts.isObjectLiteralExpression(expr)) {
    const fields: Record<string, SmtValue> = {}
    for (const prop of expr.properties) {
      if (ts.isPropertyAssignment(prop)) {
        const key =
          ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text : undefined
        if (key === undefined) throw new Error("SMT compiler: unsupported computed object key")
        fields[key] = compileExpression(prop.initializer, env, compilation)
      } else if (ts.isShorthandPropertyAssignment(prop)) {
        const key = prop.name.text
        const bound = env.get(key)
        if (bound === undefined)
          throw new Error(`SMT compiler: unbound shorthand property "${key}"`)
        fields[key] = bound
      } else if (ts.isSpreadAssignment(prop)) {
        const spread = compileExpression(prop.expression, env, compilation)
        if (spread.kind !== "record") throw new Error("SMT compiler: cannot spread non-record")
        Object.assign(fields, spread.fields)
      } else {
        throw new Error("SMT compiler: unsupported object literal member")
      }
    }
    return { kind: "record", fields }
  }
  if (ts.isPrefixUnaryExpression(expr)) {
    const value = compileExpression(expr.operand, env, compilation)
    const operand = expectExpr(value, "unary operand")
    if (expr.operator === ts.SyntaxKind.ExclamationToken) return bool(`(not ${operand})`)
    const isSign =
      expr.operator === ts.SyntaxKind.MinusToken || expr.operator === ts.SyntaxKind.PlusToken
    if (isSign && value.kind === "expr") {
      if (value.sort === "string")
        throw new Error("SMT compiler: converting a string to a number is not modelled")
      const number = value.sort === "bool" ? `(ite ${operand} 1 0)` : operand
      const smt = expr.operator === ts.SyntaxKind.MinusToken ? `(- ${number})` : number
      return value.real
        ? { kind: "expr", smt, real: true, sort: "number" }
        : { kind: "expr", smt, sort: "number" }
    }
    throw new Error(`SMT compiler: unsupported unary operator ${ts.SyntaxKind[expr.operator]}`)
  }
  if (ts.isBinaryExpression(expr)) {
    const leftValue = compileExpression(expr.left, env, compilation)
    const operator = expr.operatorToken.kind
    // The right operand of `&&` and `||` runs only when the left one did not decide.
    const rightRegion = region(compilation, () => compileExpression(expr.right, env, compilation))
    const rightValue = rightRegion.value
    const left = expectExpr(leftValue, "left operand")
    const right = expectExpr(rightValue, "right operand")
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken)
      requireBranch(compilation, left, rightRegion.needs, "true")
    else if (operator === ts.SyntaxKind.BarBarToken)
      requireBranch(compilation, left, "true", rightRegion.needs)
    else if (rightRegion.needs !== "true") compilation.safety.push(rightRegion.needs)
    switch (expr.operatorToken.kind) {
      case ts.SyntaxKind.AmpersandAmpersandToken:
        return bool(`(and ${left} ${right})`)
      case ts.SyntaxKind.BarBarToken:
        return bool(`(or ${left} ${right})`)
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return bool(strictEquals(leftValue, rightValue))
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return bool(`(not ${strictEquals(leftValue, rightValue)})`)
      case ts.SyntaxKind.LessThanToken:
        return bool(`(< ${left} ${right})`)
      case ts.SyntaxKind.LessThanEqualsToken:
        return bool(`(<= ${left} ${right})`)
      case ts.SyntaxKind.GreaterThanToken:
        return bool(`(> ${left} ${right})`)
      case ts.SyntaxKind.GreaterThanEqualsToken:
        return bool(`(>= ${left} ${right})`)
      case ts.SyntaxKind.PlusToken:
        return arithmetic("+", leftValue, rightValue, compilation)
      case ts.SyntaxKind.MinusToken:
        return arithmetic("-", leftValue, rightValue, compilation)
      case ts.SyntaxKind.AsteriskToken:
        return arithmetic("*", leftValue, rightValue, compilation)
      default:
        throw new Error(
          `SMT compiler: unsupported binary operator ${ts.SyntaxKind[expr.operatorToken.kind]}`,
        )
    }
  }
  if (ts.isConditionalExpression(expr)) {
    const cond = expectExpr(
      compileExpression(expr.condition, env, compilation),
      "ternary condition",
    )
    const whenTrue = region(compilation, () => compileExpression(expr.whenTrue, env, compilation))
    const whenFalse = region(compilation, () => compileExpression(expr.whenFalse, env, compilation))
    requireBranch(compilation, cond, whenTrue.needs, whenFalse.needs)
    return mergeIte(cond, whenTrue.value, whenFalse.value)
  }

  throw new Error(`SMT compiler: unsupported expression kind ${ts.SyntaxKind[expr.kind]}`)
}

/** What runs after a block that does not return: the statements that follow it, in their own scope. */
type Continuation = () => SmtValue

/** `value` under names, so both branches of an `if` can use what follows without copying it. */
function sharedNames(
  value: SmtValue,
  compilation: Compilation,
  bindings: [name: string, smt: string][],
): SmtValue {
  if (value.kind === "record") {
    const fields: Record<string, SmtValue> = {}
    for (const [key, field] of Object.entries(value.fields))
      fields[key] = sharedNames(field, compilation, bindings)
    return { kind: "record", fields }
  }
  // `!` is valid in an SMT symbol and in no domain name, so no input can be captured.
  const name = `next!${compilation.nextShared++}`
  bindings.push([name, value.smt])
  return { ...value, smt: name }
}

function bindShared(value: SmtValue, bindings: readonly [string, string][]): SmtValue {
  if (value.kind === "record") {
    const fields: Record<string, SmtValue> = {}
    for (const [key, field] of Object.entries(value.fields))
      fields[key] = bindShared(field, bindings)
    return { kind: "record", fields }
  }
  // Binding names are plain words, so one tokenising pass finds which the term mentions.
  const words = new Set(value.smt.match(/[\w!]+/g))
  const used = bindings.filter(([name]) => words.has(name))
  if (used.length === 0) return value
  const list = used.map(([name, smt]) => `(${name} ${smt})`).join(" ")
  return { ...value, smt: `(let (${list}) ${value.smt})` }
}

/** `env` as a statement list sees it: a name it declares hides the outer one from the first line. */
function blockScope(
  statements: readonly ts.Statement[],
  env: ReadonlyMap<string, SmtValue>,
): ReadonlyMap<string, SmtValue> {
  const scope = new Map(env)
  for (const statement of statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name)) scope.delete(declaration.name.text)
    }
  }
  return scope
}

function compileStatements(
  statements: readonly ts.Statement[],
  index: number,
  outerEnv: ReadonlyMap<string, SmtValue>,
  compilation: Compilation,
  next: Continuation | undefined,
): SmtValue {
  if (index >= statements.length) {
    if (next !== undefined) return next()
    throw new Error("SMT compiler: function body ended without a return statement")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `index` is below the array's length.
  const stmt = statements[index] as ts.Statement
  const env = index === 0 ? blockScope(statements, outerEnv) : outerEnv

  if (ts.isReturnStatement(stmt)) {
    if (stmt.expression === undefined) {
      throw new Error("SMT compiler: bare return without value is unsupported")
    }
    return compileExpression(stmt.expression, env, compilation)
  }

  if (ts.isVariableStatement(stmt)) {
    // A `var` outlives its block; only block-scoped bindings are modelled.
    if ((stmt.declarationList.flags & ts.NodeFlags.BlockScoped) === 0)
      throw new Error("SMT compiler: `var` is unsupported - use `const` or `let`")
    const nextEnv = new Map(env)
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) {
        throw new Error("SMT compiler: only simple initialized variable bindings are supported")
      }
      nextEnv.set(decl.name.text, compileExpression(decl.initializer, nextEnv, compilation))
    }
    return compileStatements(statements, index + 1, nextEnv, compilation, next)
  }

  if (ts.isBlock(stmt)) {
    return compileStatements(stmt.statements, 0, env, compilation, () =>
      compileStatements(statements, index + 1, env, compilation, next),
    )
  }

  if (ts.isIfStatement(stmt)) {
    const cond = expectExpr(compileExpression(stmt.expression, env, compilation), "if condition")
    // Compiled once, in the scope of the `if` itself: a branch's own bindings must not reach it.
    const bindings: [string, string][] = []
    let rest: { readonly value: SmtValue; readonly needs: string } | undefined
    const after: Continuation = () => {
      if (rest === undefined) {
        const compiled = region(compilation, () =>
          compileStatements(statements, index + 1, env, compilation, next),
        )
        const value = sharedNames(compiled.value, compilation, bindings)
        const needs =
          compiled.needs === "true"
            ? "true"
            : expectExpr(
                sharedNames({ kind: "expr", smt: compiled.needs }, compilation, bindings),
                "safety",
              )
        rest = { value, needs }
      }
      if (rest.needs !== "true") compilation.safety.push(rest.needs)
      return rest.value
    }
    const branch = (body: ts.Statement | undefined) =>
      region(compilation, () =>
        body === undefined
          ? after()
          : compileStatements(
              ts.isBlock(body) ? body.statements : [body],
              0,
              env,
              compilation,
              after,
            ),
      )
    const then = branch(stmt.thenStatement)
    const other = branch(stmt.elseStatement)
    if (then.needs !== "true" || other.needs !== "true") {
      const needs = `(ite ${cond} ${then.needs} ${other.needs})`
      compilation.safety.push(
        expectExpr(bindShared({ kind: "expr", smt: needs }, bindings), "safety"),
      )
    }
    return bindShared(mergeIte(cond, then.value, other.value), bindings)
  }

  throw new Error(`SMT compiler: unsupported statement kind ${ts.SyntaxKind[stmt.kind]}`)
}

function parseFunction(fn: Function | string): ts.ArrowFunction | ts.FunctionExpression {
  const source = typeof fn === "string" ? fn : fn.toString()
  // Wrap in parens so both arrow functions and `function (...) {}` parse as an expression.
  const wrapped = `const __fn = (${source});`
  const sf = ts.createSourceFile(
    "verified-fn.ts",
    wrapped,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  // A tree with holes in it would compile to whatever the parser guessed.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the parser sets this field on every source file; the type omits it.
  const { parseDiagnostics } = sf as ts.SourceFile & {
    readonly parseDiagnostics: readonly ts.Diagnostic[]
  }
  if (parseDiagnostics.length > 0) throw new Error("SMT compiler: function source does not parse")
  const first = sf.statements[0]
  if (first === undefined || !ts.isVariableStatement(first)) {
    throw new Error("SMT compiler: failed to parse function source")
  }
  const init = first.declarationList.declarations[0]?.initializer
  const fnNode = init !== undefined && ts.isParenthesizedExpression(init) ? init.expression : init
  if (fnNode === undefined || (!ts.isArrowFunction(fnNode) && !ts.isFunctionExpression(fnNode))) {
    throw new Error("SMT compiler: expected arrow function or function expression")
  }
  const isAsync = fnNode.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true
  if (isAsync || fnNode.asteriskToken !== undefined)
    throw new Error("SMT compiler: async and generator functions are unsupported")
  if (fnNode.parameters.some((param) => param.dotDotDotToken !== undefined))
    throw new Error("SMT compiler: rest parameters are unsupported")

  return fnNode
}

/** The property a destructuring element reads, however its name is spelled. */
function bindingKey(element: ts.BindingElement): string {
  const name = element.propertyName ?? element.name
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    return name.text
  throw new Error("SMT compiler: computed or nested destructuring is not supported")
}

/** The names `fn`'s first parameter destructures, or `undefined` when it takes it whole. */
export function destructuredKeys(fn: Function | string): readonly string[] | undefined {
  const first = parseFunction(fn).parameters[0]?.name
  if (first === undefined || !ts.isObjectBindingPattern(first)) return undefined
  return first.elements.map(bindingKey)
}

/**
 * Compile a pure JS/TS function (passed directly as a function value or source string) into an
 * `SmtValue` given symbolic parameter bindings.
 */
export function compileFunctionToSmt(
  fn: Function | string,
  argValues: readonly SmtValue[],
  safety: string[] = [],
): SmtValue {
  const compilation: Compilation = { safety, nextShared: 0 }
  const fnNode = parseFunction(fn)

  const env = new Map<string, SmtValue>()
  fnNode.parameters.forEach((param, idx) => {
    const value = argValues[idx]
    if (value === undefined) {
      throw new Error(`SMT compiler: missing symbolic argument at index ${idx}`)
    }
    if (ts.isIdentifier(param.name)) {
      env.set(param.name.text, value)
    } else if (ts.isObjectBindingPattern(param.name)) {
      if (value.kind !== "record") {
        throw new Error(
          `SMT compiler: destructured parameter at index ${idx} requires an object domain`,
        )
      }
      for (const el of param.name.elements) {
        if (!ts.isIdentifier(el.name) || el.dotDotDotToken !== undefined) {
          throw new Error("SMT compiler: nested and rest destructuring are not yet supported")
        }
        const propKey = bindingKey(el)
        const field = value.fields[propKey]
        if (field === undefined) {
          throw new Error(`SMT compiler: unknown destructured property "${propKey}"`)
        }
        env.set(el.name.text, field)
      }
    } else {
      throw new Error("SMT compiler: unsupported parameter binding pattern")
    }
  })

  if (ts.isBlock(fnNode.body)) {
    return compileStatements(fnNode.body.statements, 0, env, compilation, undefined)
  }
  return compileExpression(fnNode.body, env, compilation)
}
