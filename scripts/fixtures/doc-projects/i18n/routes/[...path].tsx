import type { Route } from "./+types/[...path]"

export default function Page({ data }: Route.ComponentProps) {
  return <p>{`${data.locale}:${data.page}`}</p>
}
