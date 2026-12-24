import { CodeBlock } from "../highlight"

// The five UI adapters, shown as a CSS-only switcher: the SAME routes/loaders/actions/islands -
// only the adapter import changes. Real packages (@nifrajs/web-<fw>), so the swap is truthful.
const FW_TABS = [
  {
    key: "react",
    label: "React",
    code: `// The adapter is the one line that changes per framework:
import { reactAdapter } from "@nifrajs/web-react"
export default createWebApp({ adapter: reactAdapter, manifest, clientEntry })

// routes/hello.tsx - your page, written in React
export function Page({ data }: { data: { name: string } }) {
  return <h1>Hello {data.name}</h1>
}`,
  },
  {
    key: "solid",
    label: "Solid",
    code: `// The adapter is the one line that changes per framework:
import { solidAdapter } from "@nifrajs/web-solid"
export default createWebApp({ adapter: solidAdapter, manifest, clientEntry })

// routes/hello.tsx - same page, Solid's fine-grained JSX
export function Page(props: { data: { name: string } }) {
  return <h1>Hello {props.data.name}</h1>
}`,
  },
  {
    key: "vue",
    label: "Vue",
    code: `// The adapter is the one line that changes per framework:
import { vueAdapter } from "@nifrajs/web-vue"
export default createWebApp({ adapter: vueAdapter, manifest, clientEntry })

<!-- routes/hello.vue - same page, as a Vue SFC -->
<script setup lang="ts">defineProps<{ data: { name: string } }>()</script>
<template><h1>Hello {{ data.name }}</h1></template>`,
  },
  {
    key: "preact",
    label: "Preact",
    code: `// The adapter is the one line that changes per framework:
import { preactAdapter } from "@nifrajs/web-preact"
export default createWebApp({ adapter: preactAdapter, manifest, clientEntry })

// routes/hello.tsx - same page; Preact's 3 KB runtime, identical React API
export function Page({ data }: { data: { name: string } }) {
  return <h1>Hello {data.name}</h1>
}`,
  },
  {
    key: "svelte",
    label: "Svelte",
    code: `// The adapter is the one line that changes per framework:
import { svelteAdapter } from "@nifrajs/web-svelte"
export default createWebApp({ adapter: svelteAdapter, manifest, clientEntry })

<!-- routes/hello.svelte - same page, as a Svelte component -->
<script lang="ts">export let data: { name: string }</script>
<h1>Hello {data.name}</h1>`,
  },
] as const

export function FrameworkSwitcher() {
  return (
    <div className="home-fw">
      {FW_TABS.map((tab, i) => (
        <input
          key={tab.key}
          type="radio"
          name="home-fw"
          id={`home-fw-${tab.key}`}
          className="home-fw-radio"
          aria-label={tab.label}
          defaultChecked={i === 0}
        />
      ))}
      <div className="home-fw-tabs">
        {FW_TABS.map((tab) => (
          <label key={tab.key} htmlFor={`home-fw-${tab.key}`}>
            {tab.label}
          </label>
        ))}
      </div>
      <div className="home-fw-panels">
        {FW_TABS.map((tab) => (
          <div key={tab.key} className="home-fw-panel" data-fw={tab.key}>
            <CodeBlock code={tab.code} lang="ts" />
          </div>
        ))}
      </div>
    </div>
  )
}
