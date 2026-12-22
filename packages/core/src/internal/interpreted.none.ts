/** Only Bun builds executables without a JIT: see ./interpreted.bun.ts, which Bun resolves instead. */
export function codeIsInterpreted(): boolean {
  return false
}
