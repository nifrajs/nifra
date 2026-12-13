/**
 * `@nifrajs/web-vue/image` - a CLS-safe responsive Vue `<Image>`. A thin wrapper over `resolveImage` from
 * `@nifrajs/image`: it computes the responsive `<img>` attributes (`src`/`srcset`/`sizes`/`width`/`height`/
 * `loading`/`decoding`/`fetchpriority` via `toHtmlAttrs`) and renders an `<img>`. Extra attributes
 * (`class`, `style`, `id`, `data-*`, listeners) fall through to the `<img>` via Vue's attribute
 * inheritance. Resizing is delegated to the `loader` (an image CDN); nifra bundles no codec. No template.
 */
import {
  type ImageInputProps,
  type ImageLoader,
  resolveImage,
  type StaticImageData,
  toHtmlAttrs,
} from "@nifrajs/image"
import { defineComponent, h, type PropType } from "vue"

export const Image = defineComponent({
  name: "NifraImage",
  // Declared props are routed to `props` (not fall-through attrs), so nifra-only props
  // (loader/widths/quality/priority) never leak to the DOM; everything else falls through to <img>.
  props: {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue's string/object constructors describe URL or imported metadata props; resolveImage checks intrinsic dimensions before rendering.
    src: { type: [String, Object] as PropType<string | StaticImageData>, required: true },
    width: { type: Number, required: false, default: undefined },
    height: { type: Number, required: false, default: undefined },
    alt: { type: String, required: true },
    sizes: { type: String, required: false, default: undefined },
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue PropType narrows runtime Array prop to readonly number[]
    widths: { type: Array as PropType<readonly number[]>, required: false, default: undefined },
    quality: { type: Number, required: false, default: undefined },
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue PropType narrows runtime String prop to loading literal union
    loading: { type: String as PropType<"lazy" | "eager">, required: false, default: undefined },
    priority: { type: Boolean, required: false, default: undefined },
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue PropType narrows runtime Function prop to ImageLoader
    loader: { type: Function as PropType<ImageLoader>, required: false, default: undefined },
  },
  setup(props) {
    return () => {
      // Build ImageProps with explicit assignments so an unset optional is *absent*, not `undefined`
      // (exactOptionalPropertyTypes). resolveImage validates width/height > 0 (CLS contract).
      const common: {
        alt: string
        sizes?: string
        widths?: readonly number[]
        quality?: number
        loading?: "lazy" | "eager"
        priority?: boolean
      } = { alt: props.alt }
      if (props.sizes !== undefined) common.sizes = props.sizes
      if (props.widths !== undefined) common.widths = props.widths
      if (props.quality !== undefined) common.quality = props.quality
      if (props.loading !== undefined) common.loading = props.loading
      if (props.priority !== undefined) common.priority = props.priority
      let input: ImageInputProps
      if (typeof props.src === "string") {
        input = {
          ...common,
          src: props.src,
          width: props.width ?? Number.NaN,
          height: props.height ?? Number.NaN,
        }
      } else {
        const assetInput: {
          src: Exclude<ImageInputProps["src"], string>
          alt: string
          sizes?: string
          widths?: readonly number[]
          quality?: number
          loading?: "lazy" | "eager"
          priority?: boolean
          width?: number
          height?: number
        } = {
          ...common,
          src: props.src,
        }
        if (props.width !== undefined) assetInput.width = props.width
        if (props.height !== undefined) assetInput.height = props.height
        input = assetInput
      }
      return h("img", { ...toHtmlAttrs(resolveImage(input, props.loader)) })
    }
  },
})
