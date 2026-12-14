export { compileRoutePattern, expandOptionalParams } from "@nifrajs/kit/router/compile"
export { paramConstraint } from "@nifrajs/kit/router/constraint"
export type { FilledRoutePath } from "@nifrajs/kit/router/fill"
export { fillRoutePath } from "@nifrajs/kit/router/fill"
export { matchRoutePattern } from "@nifrajs/kit/router/matcher"
export type { MixedSegmentShape } from "@nifrajs/kit/router/mixed"
export {
  constrainedParts,
  matchMixedSegment,
  mixedSegmentShape,
  mixedSegmentSource,
} from "@nifrajs/kit/router/mixed"
export {
  browserPathSegment,
  decodePathSegment,
  encodePathSegment,
} from "@nifrajs/kit/router/path-codec"
export { isSameOriginPath } from "@nifrajs/kit/router/same-origin-path"
export type {
  CompiledRoutePattern,
  MixedPart,
  ParamConstraint,
  RoutePatternMatch,
  RoutePatternSegment,
} from "@nifrajs/kit/router/segments"
export { decodeRouteParams } from "@nifrajs/kit/router/segments"
export {
  compareMixedPartsSpecificity,
  compareRoutePatternSpecificity,
  sortRoutesBySpecificity,
} from "@nifrajs/kit/router/specificity"
