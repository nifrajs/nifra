import type { Route } from "./+types/index"

export default function Index({ data }: Route.ComponentProps) {
  return <p>{data.me.id ?? "Guest"}</p>
}
