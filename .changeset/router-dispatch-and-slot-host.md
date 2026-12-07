---
"@nifrajs/agent-protocol": patch
"@nifrajs/coding-agent": patch
"@nifrajs/core": patch
"@nifrajs/i18n": patch
"@nifrajs/image": patch
"@nifrajs/schema": patch
"@nifrajs/web": patch
"@nifrajs/web-preact": patch
"@nifrajs/web-react": patch
"@nifrajs/web-solid": patch
"@nifrajs/web-svelte": patch
"@nifrajs/web-vue": patch
---

Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.

Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
parser.
