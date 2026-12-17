/** Flattens an intersection into a single object type for readable hovers. */
export type Prettify<T> = { [K in keyof T]: T[K] } & {}

type ParamNameStart =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "f"
  | "g"
  | "h"
  | "i"
  | "j"
  | "k"
  | "l"
  | "m"
  | "n"
  | "o"
  | "p"
  | "q"
  | "r"
  | "s"
  | "t"
  | "u"
  | "v"
  | "w"
  | "x"
  | "y"
  | "z"
  | "A"
  | "B"
  | "C"
  | "D"
  | "E"
  | "F"
  | "G"
  | "H"
  | "I"
  | "J"
  | "K"
  | "L"
  | "M"
  | "N"
  | "O"
  | "P"
  | "Q"
  | "R"
  | "S"
  | "T"
  | "U"
  | "V"
  | "W"
  | "X"
  | "Y"
  | "Z"
  | "_"

type ParamNameChar = ParamNameStart | "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"

/** The longest parameter name at the start of `Text`, and the text after it. */
type TakeParamName<
  Text extends string,
  Name extends string = "",
> = Text extends `${infer Char}${infer Rest}`
  ? Char extends (Name extends "" ? ParamNameStart : ParamNameChar)
    ? TakeParamName<Rest, `${Name}${Char}`>
    : [Name, Text]
  : [Name, ""]

/**
 * Whether a colon is literal text: one with no name after it, or one that follows a name character
 * and whose name runs to the end of the segment (`/things:batchGet`).
 */
type IsLiteralColon<
  Before extends string,
  Name extends string,
  Rest extends string,
> = Name extends ""
  ? true
  : Before extends `${string}${ParamNameChar}`
    ? Rest extends "" | `/${string}`
      ? true
      : false
    : false

/**
 * Extracts `:param` and trailing `*wildcard` names from a route-path literal into
 * a string→string record: `/users/:id/posts/:postId` → `{ id: string; postId:
 * string }`, `/files/*path` → `{ path: string }`, `/files/*` → `{ "*": string }`.
 * A name ends where the router ends it, at the first character that cannot be part of one, so
 * `/files/:name.json` → `{ name: string }` and `/v:major.:minor` → `{ major: string; minor: string }`.
 * A constraint does not change the type: `/users/:id{[0-9]+}` → `{ id: string }`.
 * A non-literal `string` path widens to `Record<string, string>`.
 */
type RawParams<Path extends string> = string extends Path
  ? Record<string, string>
  : Path extends `${infer Before}:${infer After}`
    ? TakeParamName<After> extends [infer Name extends string, infer Rest extends string]
      ? IsLiteralColon<Before, Name, Rest> extends true
        ? RawParams<Rest>
        : Record<Name, string> & RawParams<Rest>
      : never
    : Path extends `${infer _Start}*${infer Wild}`
      ? Record<Wild extends "" ? "*" : Wild, string>
      : Record<never, string>

/** `[constraint, rest]` for a leading `{...}`, else `["", Text]`. One nested level, for `{[0-9]{2}}`.
 * An approximation of the runtime grammar, not a copy: odd forms such as a zero repeat count, `/:a:b`
 * (the second colon is literal at runtime) or `/:id*` can type differently from how they match. The
 * runtime router is the authority; these types only need to be right for ordinary route paths. */
type TakeConstraint<Text extends string> = Text extends `{${infer Inner}}${infer Rest}`
  ? Inner extends `[${string}` | `\\${string}` | `${string}|${string}`
    ? Inner extends `${string}{${string}`
      ? Rest extends `}${infer After}`
        ? [`{${Inner}}}`, After]
        : ["", Text]
      : [`{${Inner}}`, Rest]
    : ["", Text]
  : ["", Text]

/**
 * Whether `Run` is nothing but whole-segment optional parameters, each with or without a constraint:
 * `/:a?`, `/:a?/:b?`, `/:id{[0-9]+}?`.
 */
type IsOptionalRun<Run extends string> = Run extends ""
  ? true
  : Run extends `/:${infer After}`
    ? TakeParamName<After> extends [infer Name extends string, infer Tail extends string]
      ? TakeConstraint<Tail> extends [string, `?${infer Rest}`]
        ? Name extends ""
          ? false
          : IsOptionalRun<Rest>
        : false
      : false
    : false

/** `[head, run]` for a path ending in `:name?` segments, else `false`; the same cut the router makes. */
type SplitOptionalRun<
  Path extends string,
  Head extends string = "",
> = Path extends `${infer Before}/:${infer After}`
  ? IsOptionalRun<`/:${After}`> extends true
    ? [`${Head}${Before}`, `/:${After}`]
    : SplitOptionalRun<After, `${Head}${Before}/:`>
  : false

/** `Head`, then `Head` with each longer prefix of `Run` appended - the `?` marks dropped. */
type OptionalForms<Head extends string, Run extends string, Done extends string = ""> =
  | (`${Head}${Done}` extends "" ? "/" : `${Head}${Done}`)
  | (Run extends `/:${infer After}`
      ? TakeParamName<After> extends [infer Name extends string, infer Tail extends string]
        ? TakeConstraint<Tail> extends [infer Constraint extends string, `?${infer Rest}`]
          ? OptionalForms<Head, Rest, `${Done}/:${Name}${Constraint}`>
          : never
        : never
      : never)

/** The registry keys of a route path: `/users/:id?` is `"/users" | "/users/:id"`, others are themselves. */
export type RoutePaths<Path extends string> = Path extends `${string}?`
  ? SplitOptionalRun<Path> extends [infer Head extends string, infer Run extends string]
    ? OptionalForms<Head, Run>
    : Path
  : Path

/** One concrete path's request text: each parameter replaced by `${string}`, literal text kept. */
type PathText<Path extends string> = Path extends `${infer Before}:${infer After}`
  ? TakeParamName<After> extends [infer Name extends string, infer Rest extends string]
    ? IsLiteralColon<Before, Name, Rest> extends true
      ? `${Before}:${Name}${PathText<Rest>}`
      : TakeConstraint<Rest> extends [string, infer Tail extends string]
        ? `${Before}${string}${PathText<Tail>}`
        : never
    : never
  : Path extends `${infer Start}/*${string}`
    ? `${Start}/${string}`
    : Path

/**
 * The text of a request a route path serves, as a template: `/users/:id` → `` `/users/${string}` ``,
 * `/files/:name.json` → `` `/files/${string}.json` ``, `/files/*path` → `` `/files/${string}` ``.
 * Literal text is kept, so a value has to carry it. A constraint is not checked - `/users/:id{[0-9]+}`
 * is `` `/users/${string}` `` - and a path ending in optional parameters is one template per form:
 * `/users/:id?` → `` "/users" | `/users/${string}` ``. A non-literal `string` path stays `string`.
 */
export type RequestPath<Path extends string> = string extends Path
  ? string
  : RoutePaths<Path> extends infer Form extends string
    ? Form extends unknown
      ? PathText<Form>
      : never
    : never

/**
 * The params a handler for `Path` reads. A parameter in a trailing optional run is optional, since
 * the one handler serves the path with and without it: `/users/:id?` → `{ id?: string }`.
 */
export type Params<Path extends string> = Path extends `${string}?`
  ? SplitOptionalRun<Path> extends [infer Head extends string, infer Run extends string]
    ? Prettify<RawParams<Head> & Partial<RawParams<Run>>>
    : Prettify<RawParams<Path>>
  : Prettify<RawParams<Path>>
