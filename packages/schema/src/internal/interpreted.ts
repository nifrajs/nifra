/** Only Bun builds executables without a JIT: see ./interpreted.bun.ts. */
export function codeIsInterpreted(): boolean {
  return false
}
