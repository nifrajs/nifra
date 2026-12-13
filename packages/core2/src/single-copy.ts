import type { SingleCopyOptions, SingleCopyPlan } from "./single-copy/declaration.ts"
import { buildPlugin, type SingleCopyPlugin } from "./single-copy/plugin.ts"
import { registerPlugin } from "./single-copy/register.ts"

export {
  IDENTITY_SENSITIVE_PACKAGES,
  matchesSingleCopyDeclaration,
  readSingleCopyDeclaration,
  readSingleCopyStrict,
  SINGLE_COPY_STRICT_ENV,
  type SingleCopyOptions,
  type SingleCopyPlan,
  type SingleCopyRedirect,
  type SingleCopySkip,
  type SingleCopySkipReason,
} from "./single-copy/declaration.ts"
export { planSingleCopy, singleCopyPackageNames } from "./single-copy/discovery.ts"
export type { SingleCopyPlugin } from "./single-copy/plugin.ts"
export {
  readSingleCopyRegistration,
  SINGLE_COPY_REGISTER_SPECIFIER,
  type SingleCopyRegistration,
} from "./single-copy/preload.ts"
export { SINGLE_COPY_ACTIVE } from "./single-copy/register.ts"

/** Resolve declared dependencies from the application root during builds or at runtime. */
export function singleCopyPlugin(options: SingleCopyOptions = {}): SingleCopyPlugin {
  return buildPlugin(options, (path, root) => Bun.resolveSync(path, root))
}

/** Install the resolver once for the current application. */
export function registerSingleCopy(options: SingleCopyOptions = {}): SingleCopyPlan {
  return registerPlugin(options, singleCopyPlugin, (plugin) => Bun.plugin(plugin))
}
