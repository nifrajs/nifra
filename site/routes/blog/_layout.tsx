import type { ReactNode } from "react"
import { BLOG_CSS } from "../../shared/blog-styles"

// Blog pages are plain prose articles: root layout chrome, narrow measure, no docs sidebar.
export default function BlogLayout(props: { children: ReactNode }) {
  return (
    <div className="blog">
      <style>{BLOG_CSS}</style>
      {props.children}
    </div>
  )
}
