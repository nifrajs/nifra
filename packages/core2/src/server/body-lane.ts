import { bodyReaders } from "@nifrajs/kit/server/body-lane"

export {
  crossSiteFormRefused,
  type FormOrigins,
  type FramedBodyArgs,
  guardsBodylessForm,
  readBodyFramed,
  SCHEMA_BODY_READER,
  type SchemaBodyReader,
} from "@nifrajs/kit/server/body-lane"
export const { readBoundedJsonSource, readBoundedJsonNow, readBodyFramedNow } =
  /* @__PURE__ */ bodyReaders("Deno" in globalThis)
