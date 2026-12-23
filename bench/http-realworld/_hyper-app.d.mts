export declare function serveHyper(
  port: number,
  orders: readonly unknown[],
  hash?: (body: Uint8Array) => string,
): void
