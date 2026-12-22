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

export type SmtValue =
  | { readonly kind: "expr"; readonly smt: string; readonly real?: true }
  | { readonly kind: "record"; readonly fields: Readonly<Record<string, SmtValue>> }

export interface FlattenedDomain {
  readonly declarations: readonly string[]
  readonly constraints: readonly string[]
  readonly env: ReadonlyMap<string, SmtValue>
  readonly symbolToPath: ReadonlyMap<string, string>
}

function escapeSmtString(value: string): string {
  return `"${value.replaceAll('"', '""')}"`
}

function formatNumber(n: number): string {
  return n < 0 ? `(- ${Math.abs(n)})` : String(n)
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
    return { kind: "expr", smt: symPrefix }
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
      ? { kind: "expr", smt: symPrefix, real: true }
      : { kind: "expr", smt: symPrefix }
  }
  if (type.kind === "string") {
    declarations.push(`(declare-const ${symPrefix} String)`)
    if (type.nonEmpty === true) constraints.push(`(assert (> (str.len ${symPrefix}) 0))`)
    return { kind: "expr", smt: symPrefix }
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
  return { kind: "expr", smt: symPrefix }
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
    const smt = `(ite ${cond} ${thenVal.smt} ${elseVal.smt})`
    return thenVal.real || elseVal.real ? { kind: "expr", smt, real: true } : { kind: "expr", smt }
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
  return { kind: "expr", smt }
}

function compileExpression(
  expr: ts.Expression,
  env: ReadonlyMap<string, SmtValue>,
  compilation: Compilation,
): SmtValue {
  if (ts.isParenthesizedExpression(expr)) {
    return compileExpression(expr.expression, env, compilation)
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return { kind: "expr", smt: "true" }
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return { kind: "expr", smt: "false" }
  if (ts.isNumericLiteral(expr)) {
    return expr.text.includes(".")
      ? { kind: "expr", smt: expr.text, real: true }
      : { kind: "expr", smt: expr.text }
  }
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return { kind: "expr", smt: escapeSmtString(expr.text) }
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
    const operand = expectExpr(compileExpression(expr.operand, env, compilation), "unary operand")
    if (expr.operator === ts.SyntaxKind.ExclamationToken)
      return { kind: "expr", smt: `(not ${operand})` }
    if (expr.operator === ts.SyntaxKind.MinusToken) return { kind: "expr", smt: `(- ${operand})` }
    if (expr.operator === ts.SyntaxKind.PlusToken) return { kind: "expr", smt: operand }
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
        return { kind: "expr", smt: `(and ${left} ${right})` }
      case ts.SyntaxKind.BarBarToken:
        return { kind: "expr", smt: `(or ${left} ${right})` }
      case ts.SyntaxKind.EqualsEqualsEqualsToken:
        return { kind: "expr", smt: `(= ${left} ${right})` }
      case ts.SyntaxKind.ExclamationEqualsEqualsToken:
        return { kind: "expr", smt: `(not (= ${left} ${right}))` }
      case ts.SyntaxKind.LessThanToken:
        return { kind: "expr", smt: `(< ${left} ${right})` }
      case ts.SyntaxKind.LessThanEqualsToken:
        return { kind: "expr", smt: `(<= ${left} ${right})` }
      case ts.SyntaxKind.GreaterThanToken:
        return { kind: "expr", smt: `(> ${left} ${right})` }
      case ts.SyntaxKind.GreaterThanEqualsToken:
        return { kind: "expr", smt: `(>= ${left} ${right})` }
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

function compileStatements(
  statements: readonly ts.Statement[],
  index: number,
  env: ReadonlyMap<string, SmtValue>,
  compilation: Compilation,
  next: Continuation | undefined,
): SmtValue {
  if (index >= statements.length) {
    if (next !== undefined) return next()
    throw new Error("SMT compiler: function body ended without a return statement")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `index` is below the array's length.
  const stmt = statements[index] as ts.Statement

  if (ts.isReturnStatement(stmt)) {
    if (stmt.expression === undefined) {
      throw new Error("SMT compiler: bare return without value is unsupported")
    }
    return compileExpression(stmt.expression, env, compilation)
  }

  if (ts.isVariableStatement(stmt)) {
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
  const first = sf.statements[0]
  if (first === undefined || !ts.isVariableStatement(first)) {
    throw new Error("SMT compiler: failed to parse function source")
  }
  const init = first.declarationList.declarations[0]?.initializer
  const fnNode = init !== undefined && ts.isParenthesizedExpression(init) ? init.expression : init
  if (fnNode === undefined || (!ts.isArrowFunction(fnNode) && !ts.isFunctionExpression(fnNode))) {
    throw new Error("SMT compiler: expected arrow function or function expression")
  }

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
        if (!ts.isIdentifier(el.name)) {
          throw new Error("SMT compiler: nested destructuring is not yet supported")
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
