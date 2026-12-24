// The harness's readiness check and body-lane correctness probe: same client, same requests.
const url = "http://127.0.0.1:3000/api/orders"
const auth = {
  authorization: "Bearer abcdefghijklmnopqrstuvwxyz",
  cookie: "theme=dark",
  origin: "https://app.example.com",
}
const statuses: number[] = []
for (const [query, headers] of [
  ["?limit=10", auth],
  ["", auth],
  ["?limit=10&extra=1", auth],
  ["?limit=10", { ...auth, authorization: "Bearer short" }],
] as const) {
  const res = await fetch(`${url}${query}`, { headers })
  await res.arrayBuffer()
  statuses.push(res.status)
}
console.log(`probe ${statuses.join(" ")}`)
