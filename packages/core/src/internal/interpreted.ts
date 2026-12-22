// The runtime is chosen by `#interpreted`, not by this subpath's export conditions: a source checkout
// maps `@nifrajs/core/*` to files, which would skip them.
export { codeIsInterpreted } from "#interpreted"
