/**
 * `@nifrajs/web-preact/i18n` - Preact bindings for `@nifrajs/i18n`. `<I18nProvider locale messages>` builds a
 * `Formatter` (memoized) and provides it; `useT()` reads it. Both `locale` + `messages` are
 * serializable, so a loader returns them, the page renders with the negotiated catalog on the server,
 * and the client rebuilds the same formatter from the same props (no mismatch). Uses `preact` +
 * `preact/hooks` - no JSX.
 */
import {
  createFormatter,
  type Formatter,
  type FormatterOptions,
  type MessageKey,
  type RegisteredMessages,
  type Translation,
} from "@nifrajs/i18n"
import { type RichChunks, type RichRenderer, renderRich } from "@nifrajs/i18n/rich"
import { localeOfProps } from "@nifrajs/web/client"
import { type ComponentChildren, createContext, createElement, Fragment, type VNode } from "preact"
import { useContext, useMemo } from "preact/hooks"
import { RenderPropsContext } from "./router.ts"

const I18nContext = createContext<Formatter | null>(null)

// Preact's `createElement` overloads don't reconcile a typed `Context.Provider` (required `value`)
// under `exactOptionalPropertyTypes` - overload resolution drops `value` and infers the props as `{}`.
// The call is correct at runtime (proven by the tests), so invoke it through a precisely-typed element
// factory that states the real contract (`{ value }` + children), rather than scatter `any`.
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact createElement overloads drop Context.Provider's required value under exactOptionalPropertyTypes
const createProvider = createElement as (
  type: typeof I18nContext.Provider,
  props: { value: Formatter | null },
  children?: ComponentChildren,
) => VNode

export interface I18nProviderProps extends FormatterOptions {
  /** The locale to format in. Default: the page's locale tag, in an app that registers its locale
   * routing. */
  readonly locale?: string
  /** The catalog for `locale`, checked against the registered catalog type when one is declared. */
  readonly messages: Translation
  readonly children?: ComponentChildren
}

/** Provide a {@link Formatter} (built from `locale` + `messages`, with the optional `fallback`,
 * `onMissing`, `timeZone` and `numberingSystem` of `createFormatter`) to the subtree. Memoized
 * on those props, so switching locale rebuilds it and re-renders consumers; formatters are cached by
 * catalog identity, so an inline `fallback={[en]}` still yields the same instance. */
export function I18nProvider(props: I18nProviderProps): VNode {
  const { messages, fallback, onMissing, timeZone, numberingSystem } = props
  const page = localeOfProps(useContext(RenderPropsContext))
  const locale = props.locale ?? page?.lang
  if (locale === undefined) {
    throw new Error(
      "[nifra/web-preact] <I18nProvider> needs a `locale`, or an app that registers its locale routing (export `i18n` from backend/framework.ts)",
    )
  }
  const formatter = useMemo(
    () => createFormatter(locale, messages, { fallback, onMissing, timeZone, numberingSystem }),
    [locale, messages, fallback, onMissing, timeZone, numberingSystem],
  )
  return createProvider(I18nContext.Provider, { value: formatter }, props.children)
}

/** Read the current {@link Formatter} (`{ locale, t, get, n, d }`). Throws if no `<I18nProvider>` is above. */
export function useT(): Formatter {
  const formatter = useContext(I18nContext)
  if (formatter === null) {
    throw new Error("[nifra/web-preact] useT() must be used within an <I18nProvider>")
  }
  return formatter
}

/**
 * The page's locale key (`ur`, the URL segment), in an app that registers its locale routing (`i18n`
 * in `backend/framework.ts`): from the request on the server, from the URL after each navigation.
 * Without one, the nearest `<I18nProvider>`'s locale; with neither, it throws.
 */
export function useLocale(): string {
  const page = localeOfProps(useContext(RenderPropsContext))
  const formatter = useContext(I18nContext)
  const locale = page?.key ?? formatter?.locale
  if (locale === undefined) {
    throw new Error(
      "[nifra/web-preact] useLocale() needs an app that registers its locale routing (export `i18n` from backend/framework.ts), or an <I18nProvider> above it",
    )
  }
  return locale
}

/** Tag handlers for {@link rich}, by tag name: each receives its tag's content as one node. */
export type RichTags = Readonly<Record<string, (content: ComponentChildren) => ComponentChildren>>

const join = (chunks: RichChunks<ComponentChildren>): ComponentChildren =>
  chunks.length === 0
    ? null
    : chunks.length === 1
      ? chunks[0]
      : createElement(Fragment, null, ...chunks)
const PREACT_RICH: RichRenderer<ComponentChildren> = {
  join,
  lineBreak: () => createElement("br", null),
}

/**
 * The message at `key` with its tags rendered by `tags`, as Preact nodes - no HTML, no
 * `dangerouslySetInnerHTML`. `"Read the <link>terms</link>"` with
 * `{ link: (content) => <a href="/terms">{content}</a> }` renders the link around "terms"; a tag with
 * no handler renders its content as text, `<br/>` is a `<br>`, and interpolated values are always
 * text. See `@nifrajs/i18n/rich`.
 */
export function rich<M extends object = RegisteredMessages>(
  formatter: Formatter<M>,
  key: MessageKey<M>,
  tags?: RichTags,
  vars?: Readonly<Record<string, unknown>>,
): ComponentChildren {
  return renderRich(PREACT_RICH, formatter, key, tags, vars)
}
