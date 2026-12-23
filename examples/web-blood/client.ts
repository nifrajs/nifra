import { hydrateBloodIslands } from "@nifrajs/web-blood/islands"

hydrateBloodIslands(document, {
  onError: (_host, error) => console.error(error),
  onRejected: (_host, reason) => console.error(reason),
})
