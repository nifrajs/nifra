export type ElysiaApp = "http" | "realworld" | "realworld-body" | "worst" | "realtime" | "quote"
export type Runtime = "bun" | "node" | "deno"
export function isElysiaApp(name: string | undefined): name is ElysiaApp
export function isRuntime(name: string | undefined): name is Runtime
export function bundleDir(app: ElysiaApp, runtime: Runtime): string
