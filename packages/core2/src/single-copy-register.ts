import { registerSingleCopy } from "./single-copy.ts"

// Preload before application imports resolve.
registerSingleCopy()
