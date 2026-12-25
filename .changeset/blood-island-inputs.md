---
"@nifrajs/web-rust": minor
"@nifrajs/web-blood": minor
---

Blood islands handle input and change events: a guest without `scratch_ptr` receives `on_str_evt(event, handler, ptr, len)`, and can keep state between events with `env.nifra_save` / `env.nifra_load`. `@nifrajs/web-blood/nifra_ui.blood` ships the DOM encoder. A module that fails while initializing no longer leaves event listeners on the island root.
