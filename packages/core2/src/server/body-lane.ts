import { jsonSourceReader } from "@nifrajs/kit/server/body-lane"

export {
  crossSiteFormRefused,
  type FormOrigins,
  type FramedBodyArgs,
  guardsBodylessForm,
  readBodyFramed,
  readBodyFramedNow,
  readBoundedJsonNow,
  SCHEMA_BODY_READER,
  type SchemaBodyReader,
} from "@nifrajs/kit/server/body-lane"
export const readBoundedJsonSource = /* @__PURE__ */ jsonSourceReader("Deno" in globalThis)
