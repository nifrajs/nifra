const SHOTS = [
  { path: "/", body: '{"hello":"world"}' },
  { path: "/users/42", body: '{"id":"42"}' },
  { path: "/search?q=hello", body: '{"q":"hello","hits":3}' },
  {
    path: "/items",
    body: '{"ok":true,"name":"widget","qty":3}',
    init: {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"widget","qty":3}',
    },
  },
] as const

export const SHOT_COUNT = SHOTS.length

export async function measureRequest(base: string, index: number): Promise<boolean> {
  const shot = SHOTS[index % SHOT_COUNT]
  if (shot === undefined) return false
  const response = await fetch(base + shot.path, "init" in shot ? shot.init : undefined)
  const body = await response.text()
  return response.status === 200 && body === shot.body
}
