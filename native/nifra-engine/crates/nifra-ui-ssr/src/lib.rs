#![no_std]
#![deny(unsafe_op_in_unsafe_fn, clippy::undocumented_unsafe_blocks)]
//! Zero-allocation UTF-8 HTML SSR renderer for `@nifrajs/web-rust`.
//!
//! Implements Nifra's `RenderAdapter` semantics in Rust:
//! - Layout chain composition (`outer -> inner -> page`), preserving layouts on empty leaves.
//! - `keepAlive` slot wrappers (`<slot data-nifra-entry><slot data-nifra-page>`).
//! - PPR fragment rendering with `idPrefix` hydration-key namespacing.
//! - `x-nifra-swap` named slot capture (`render_slot`).
//! - Stable `hydration_head` preload markup with CSP nonce support.

extern crate alloc;

pub mod writer;

use alloc::string::String;
use alloc::vec::Vec;

pub use writer::HtmlWriter;

/// Per-render options mirrored from `@nifrajs/web`'s `RenderStreamOptions`.
#[derive(Copy, Clone, Debug, Default)]
pub struct SsrOptions<'a> {
    pub nonce: Option<&'a str>,
    pub slots: &'a [usize],
    pub id_prefix: Option<&'a str>,
    pub hydrates: bool,
}

/// Render context handed to SSR components during a single pass.
pub struct SsrContext<'a> {
    pub writer: HtmlWriter,
    pub options: SsrOptions<'a>,
    next_hk: u32,
    capture_slot: Option<&'a str>,
    capture_start: Option<usize>,
    captured_html: Option<String>,
}

impl<'a> SsrContext<'a> {
    pub fn new(options: SsrOptions<'a>) -> Self {
        Self {
            writer: HtmlWriter::new(),
            options,
            next_hk: 0,
            capture_slot: None,
            capture_start: None,
            captured_html: None,
        }
    }

    pub fn for_slot(options: SsrOptions<'a>, slot_name: &'a str) -> Self {
        Self {
            writer: HtmlWriter::new(),
            options,
            next_hk: 0,
            capture_slot: Some(slot_name),
            capture_start: None,
            captured_html: None,
        }
    }

    /// Allocates the next deterministic hydration key in this render pass.
    #[inline]
    pub fn next_hydration_key(&mut self) -> u32 {
        let k = self.next_hk;
        self.next_hk += 1;
        k
    }

    /// Renders a named `x-nifra-swap` slot. When `capture_slot` matches `name`, the outermost
    /// matching slot's inner HTML is captured for a partial swap response.
    pub fn render_named_slot(&mut self, name: &str, body: impl FnOnce(&mut Self)) {
        let start = self.writer.as_bytes().len();
        let claims_capture = self.capture_slot == Some(name) && self.capture_start.is_none();
        if claims_capture {
            self.capture_start = Some(start);
        }
        body(self);
        if claims_capture {
            let captured = &self.writer.as_str()[start..];
            self.captured_html = Some(String::from(captured));
        }
    }

    pub fn into_html(self) -> String {
        self.writer.into_string()
    }

    pub fn into_bytes(self) -> Vec<u8> {
        self.writer.into_bytes()
    }

    pub fn into_captured_slot(self) -> Option<String> {
        self.captured_html
    }
}

/// Composes a layout chain (`[outer, inner, ..., page]`) outermost-first, wrapping any chain
/// indices listed in `options.slots` in Nifra's `keepAlive` `<slot>` markers.
pub fn render_chain<F>(chain: &[F], options: SsrOptions<'_>) -> Vec<u8>
where
    F: Fn(&mut SsrContext<'_>, &mut dyn FnMut(&mut SsrContext<'_>)),
{
    let mut ctx = SsrContext::new(options);
    render_chain_at(&mut ctx, chain, 0);
    ctx.into_bytes()
}

/// Renders a layout chain and returns only the HTML inside the named `x-nifra-swap` slot.
pub fn render_slot<F>(chain: &[F], options: SsrOptions<'_>, slot_name: &str) -> Option<String>
where
    F: Fn(&mut SsrContext<'_>, &mut dyn FnMut(&mut SsrContext<'_>)),
{
    let mut ctx = SsrContext::for_slot(options, slot_name);
    render_chain_at(&mut ctx, chain, 0);
    ctx.into_captured_slot()
}

fn render_chain_at<F>(ctx: &mut SsrContext<'_>, chain: &[F], idx: usize)
where
    F: Fn(&mut SsrContext<'_>, &mut dyn FnMut(&mut SsrContext<'_>)),
{
    if idx >= chain.len() {
        return;
    }
    let wrap_keep_alive = ctx.options.slots.contains(&idx);
    if wrap_keep_alive {
        ctx.writer.write_keep_alive_open();
    }
    let mut render_child = |inner_ctx: &mut SsrContext<'_>| {
        render_chain_at(inner_ctx, chain, idx + 1);
    };
    (chain[idx])(ctx, &mut render_child);
    if wrap_keep_alive {
        ctx.writer.write_keep_alive_close();
    }
}

/// Renders an isolated PPR fragment with `id_prefix` hydration-key namespacing.
pub fn render_fragment(
    id_prefix: Option<&str>,
    hydrates: bool,
    ui: impl FnOnce(&mut SsrContext<'_>),
) -> String {
    let mut ctx = SsrContext::new(SsrOptions {
        nonce: None,
        slots: &[],
        id_prefix,
        hydrates,
    });
    ui(&mut ctx);
    ctx.into_html()
}

/// Generates stable `<head>` preload markup for the route's WASM module.
pub fn hydration_head(wasm_url: Option<&str>, nonce: Option<&str>) -> String {
    let Some(url) = wasm_url else {
        return String::new();
    };
    let mut w = HtmlWriter::with_capacity(url.len() + 128);
    w.write_raw("<link rel=\"preload\" href=\"");
    w.write_attr_value(url);
    w.write_raw("\" as=\"fetch\" type=\"application/wasm\" crossorigin");
    if let Some(n) = nonce {
        if !n.is_empty() {
            w.write_raw(" nonce=\"");
            w.write_attr_value(n);
            w.write_raw("\"");
        }
    }
    w.write_raw(">");
    w.into_string()
}

#[cfg(test)]
mod tests {
    extern crate std;
    use super::*;
    use alloc::boxed::Box;

    #[test]
    fn writer_escapes_text_attrs_and_formats_integers() {
        let mut w = HtmlWriter::new();
        w.write_raw("<p data-x=\"");
        w.write_attr_value("a\"b&<c>");
        w.write_raw("\">");
        w.write_text("1 < 2 & 3 > 0: ");
        w.write_i32(-42);
        w.write_raw(" / ");
        w.write_i32(i32::MIN);
        w.write_raw(" / ");
        w.write_u32(0);
        w.write_raw("</p>");

        assert_eq!(
            w.as_str(),
            r#"<p data-x="a&quot;b&amp;&lt;c&gt;">1 &lt; 2 &amp; 3 &gt; 0: -42 / -2147483648 / 0</p>"#
        );
    }

    #[test]
    fn render_chain_nests_layouts_and_supports_keep_alive_and_empty_leaf() {
        type NodeFn = Box<dyn Fn(&mut SsrContext<'_>, &mut dyn FnMut(&mut SsrContext<'_>))>;
        let outer: NodeFn = Box::new(|ctx, child| {
            ctx.writer.write_raw("<main data-outer>");
            child(ctx);
            ctx.writer.write_raw("</main>");
        });
        let inner: NodeFn = Box::new(|ctx, child| {
            ctx.writer.write_raw("<section data-inner>");
            child(ctx);
            ctx.writer.write_raw("</section>");
        });
        let page: NodeFn = Box::new(|ctx, _| {
            ctx.writer.write_raw("<h1>Hello</h1>");
        });
        let empty_leaf: NodeFn = Box::new(|_, _| {});

        let html = String::from_utf8(render_chain(
            &[outer, inner, page],
            SsrOptions {
                slots: &[2],
                ..Default::default()
            },
        ))
        .unwrap();
        assert_eq!(
            html,
            "<main data-outer><section data-inner><slot data-nifra-entry><slot data-nifra-page><h1>Hello</h1></slot></slot></section></main>"
        );

        let outer2: NodeFn = Box::new(|ctx, child| {
            ctx.writer.write_raw("<main>");
            child(ctx);
            ctx.writer.write_raw("</main>");
        });
        let empty_html =
            String::from_utf8(render_chain(&[outer2, empty_leaf], SsrOptions::default())).unwrap();
        assert_eq!(empty_html, "<main></main>");
    }

    #[test]
    fn render_slot_captures_only_requested_swap_slot() {
        type NodeFn = Box<dyn Fn(&mut SsrContext<'_>, &mut dyn FnMut(&mut SsrContext<'_>))>;
        let page: NodeFn = Box::new(|ctx, _| {
            ctx.writer.write_raw("<div>header");
            ctx.render_named_slot("results", |c| {
                c.writer.write_raw("<ul><li>Item 1</li></ul>");
            });
            ctx.writer.write_raw("footer</div>");
        });

        let captured = render_slot(&[page], SsrOptions::default(), "results");
        assert_eq!(captured.as_deref(), Some("<ul><li>Item 1</li></ul>"));
    }

    #[test]
    fn render_fragment_namespaces_hydration_keys_for_ppr() {
        let html = render_fragment(Some("hole-7"), true, |ctx| {
            let hk = ctx.next_hydration_key();
            ctx.writer.write_raw("<div");
            ctx.writer.write_hydration_attr(ctx.options.id_prefix, hk);
            ctx.writer.write_raw(">Dynamic</div>");
        });
        assert_eq!(html, r#"<div data-hk="hole-7-0">Dynamic</div>"#);
    }

    #[test]
    fn hydration_head_is_stable_and_supports_nonce() {
        assert_eq!(hydration_head(None, None), "");
        let h1 = hydration_head(Some("/assets/app.wasm"), Some("abc123"));
        let h2 = hydration_head(Some("/assets/app.wasm"), Some("abc123"));
        assert_eq!(h1, h2);
        assert_eq!(
            h1,
            r#"<link rel="preload" href="/assets/app.wasm" as="fetch" type="application/wasm" crossorigin nonce="abc123">"#
        );
    }
}
