import type { Version } from "../version.ts"
export type FeatureVersionOf<V extends string> = V extends `${infer Major}.${infer Minor}.${string}`
  ? `${Major}.${Minor}`
  : V
export type NifraFeatureVersion = FeatureVersionOf<Version>
