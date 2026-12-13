/**
 * `@nifrajs/web-solid/image` - a CLS-safe responsive Solid `<Image>`. A thin wrapper over `resolveImage`
 * from `@nifrajs/image`: it computes the responsive `<img>` attributes (`src`/`srcset`/`sizes`/`width`/
 * `height`/`loading`/`decoding`/`fetchpriority` via `toHtmlAttrs`) and renders an `<img>` through
 * Solid's `dynamic()`. Extra DOM props (`class`, `style`, `id`, `data-*`, handlers) pass through
 * reactively (`omit`/`merge`). Resizing is delegated to the `loader`; nifra bundles no codec.
 * No JSX (`createComponent`/`dynamic`), so the package builds with plain `tsc`.
 */
import {
  type ImageInputProps,
  type ImageLoader,
  type ImageProps,
  resolveImage,
  type StaticImageProps,
  toHtmlAttrs,
} from "@nifrajs/image"
import { dynamic, type JSX } from "@solidjs/web"
import { createComponent, merge, omit } from "solid-js"

const Img = dynamic(() => "img")

/** Attributes `resolveImage` computes - callers can't override them via DOM passthrough. */
type ComputedAttrs =
  | "src"
  | "srcset"
  | "sizes"
  | "width"
  | "height"
  | "alt"
  | "loading"
  | "decoding"
  | "fetchpriority"

export interface ImageComponentProps
  extends ImageProps,
    Omit<JSX.ImgHTMLAttributes<HTMLImageElement>, ComputedAttrs | keyof ImageProps> {
  /** CDN URL builder. Defaults to the identity loader (no transform - still CLS-safe + lazy). */
  readonly loader?: ImageLoader
}

export type StaticImageComponentProps = StaticImageProps &
  Omit<ImageComponentProps, "src" | "width" | "height">

/**
 * Render a responsive, CLS-safe `<img>`. String URLs require dimensions; asset imports infer them;
 * `priority` marks the LCP image (`eager` + `fetchpriority="high"`). Extra DOM props pass through.
 */
export function Image(props: ImageComponentProps | StaticImageComponentProps): JSX.Element {
  // Separate the nifra-only props (not valid DOM attributes) from the DOM passthrough (`rest`), keeping
  // both reactive. `rest` carries class/style/id/handlers; the computed attrs are layered over it.
  const rest = omit(
    props,
    "loader",
    "widths",
    "quality",
    "priority",
    "src",
    "width",
    "height",
    "alt",
    "sizes",
    "loading",
  )
  const attrs = (): ReturnType<typeof toHtmlAttrs> => {
    // Build ImageProps without undefined optional properties (exactOptionalPropertyTypes).
    // resolveImage validates width/height > 0 (CLS contract).
    const common: {
      alt: typeof props.alt
      sizes?: Exclude<typeof props.sizes, undefined>
      widths?: Exclude<typeof props.widths, undefined>
      quality?: Exclude<typeof props.quality, undefined>
      loading?: Exclude<typeof props.loading, undefined>
      priority?: Exclude<typeof props.priority, undefined>
    } = {
      alt: props.alt,
    }
    if (props.sizes !== undefined) common.sizes = props.sizes
    if (props.widths !== undefined) common.widths = props.widths
    if (props.quality !== undefined) common.quality = props.quality
    if (props.loading !== undefined) common.loading = props.loading
    if (props.priority !== undefined) common.priority = props.priority
    const input: ImageInputProps =
      typeof props.src === "string"
        ? {
            ...common,
            src: props.src,
            width: props.width ?? Number.NaN,
            height: props.height ?? Number.NaN,
          }
        : {
            ...common,
            src: props.src,
            ...(props.width !== undefined ? { width: props.width } : {}),
            ...(props.height !== undefined ? { height: props.height } : {}),
          }
    return toHtmlAttrs(resolveImage(input, props.loader))
  }
  return createComponent(Img, merge(rest, attrs))
}
