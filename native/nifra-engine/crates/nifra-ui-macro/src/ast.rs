//! RSX AST and `syn::parse::Parse` implementation for `view!` and `template!`.

use proc_macro2::Span;
use syn::ext::IdentExt;
use syn::parse::{Parse, ParseStream};
use syn::spanned::Spanned;
use syn::{braced, Expr, Ident, LitStr, Result, Token};

/// Void HTML elements that cannot have children and need no closing tag.
pub fn is_void_element(tag: &str) -> bool {
    matches!(
        tag,
        "area"
            | "base"
            | "br"
            | "col"
            | "embed"
            | "hr"
            | "img"
            | "input"
            | "link"
            | "meta"
            | "param"
            | "source"
            | "track"
            | "wbr"
    )
}

pub enum RsxNode {
    Element(RsxElement),
    Text(LitStr),
    Expr(RsxExpr),
    If(RsxIf),
    For(RsxFor),
}

pub struct RsxIf {
    pub cond: Expr,
    pub then_branch: Box<RsxNode>,
    pub else_branch: Option<Box<RsxNode>>,
}

pub struct RsxFor {
    pub pat: syn::Pat,
    pub iter: Expr,
    pub body: Box<RsxNode>,
}

pub struct RsxExpr {
    pub expr: Expr,
    // Retained for diagnostic span reporting in future RSX error messages.
    #[allow(dead_code)]
    pub span: Span,
}

pub struct RsxElement {
    pub tag: String,
    pub tag_span: Span,
    pub attrs: Vec<RsxAttr>,
    pub children: Vec<RsxNode>,
}

#[derive(Debug)]
pub enum AttrKind {
    /// Standard attribute: `class="btn"`, `aria-expanded={open}`, `disabled`.
    Standard(String),
    /// Delegated event listener: `on:click={handler}`.
    Event(String),
    /// Reactive class toggle: `class:danger={selected}`.
    ClassToggle(String),
    /// Reactive CSS property: `style:color={color}`.
    Style(String),
    /// Direct DOM boolean/value property: `prop:disabled={is_disabled}`.
    Prop(String),
}

pub enum AttrValue {
    /// Boolean presence attribute (`disabled`).
    BoolTrue,
    /// Static string literal (`"primary"`).
    Static(LitStr),
    /// Dynamic Rust expression (`{expr}`).
    Dynamic(Expr),
}

pub struct RsxAttr {
    pub kind: AttrKind,
    pub value: AttrValue,
    pub span: Span,
}

/// Parses an HTML tag name or hyphenated identifier (`aria-label`, `data-testid`, `chart-2d`).
fn parse_html_name(input: ParseStream<'_>) -> Result<(String, Span)> {
    let first = input.call(Ident::parse_any)?;
    let mut name = first.to_string();
    let mut span = first.span();
    while input.peek(Token![-]) {
        let _dash: Token![-] = input.parse()?;
        name.push('-');
        if input.peek(syn::LitInt) {
            let lit: syn::LitInt = input.parse()?;
            name.push_str(&lit.to_string());
            span = span.join(lit.span()).unwrap_or(span);
        } else {
            let seg = input.call(Ident::parse_any)?;
            name.push_str(&seg.to_string());
            span = span.join(seg.span()).unwrap_or(span);
        }
    }
    Ok((name, span))
}

impl Parse for RsxAttr {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        let (first, first_span) = parse_html_name(input)?;
        let (kind, span) = if input.peek(Token![:]) {
            let _colon: Token![:] = input.parse()?;
            let (second, second_span) = parse_html_name(input)?;
            let joined = first_span.join(second_span).unwrap_or(first_span);
            let kind = match first.as_str() {
                "on" => AttrKind::Event(second),
                "class" => AttrKind::ClassToggle(second),
                "style" => AttrKind::Style(second),
                "prop" => AttrKind::Prop(second),
                other => {
                    return Err(syn::Error::new(
                        first_span,
                        format!(
                            "unknown attribute namespace `{other}:`; expected `on:`, `class:`, `style:`, or `prop:`"
                        ),
                    ));
                }
            };
            (kind, joined)
        } else {
            (AttrKind::Standard(first), first_span)
        };

        let value = if input.peek(Token![=]) {
            let _eq: Token![=] = input.parse()?;
            if input.peek(LitStr) {
                AttrValue::Static(input.parse()?)
            } else if input.peek(syn::token::Brace) {
                let content;
                braced!(content in input);
                AttrValue::Dynamic(content.parse()?)
            } else {
                return Err(input.error("expected string literal or `{expr}` for attribute value"));
            }
        } else {
            AttrValue::BoolTrue
        };

        Ok(Self { kind, value, span })
    }
}

impl Parse for RsxElement {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        let _lt: Token![<] = input.parse()?;
        let (tag, tag_span) = parse_html_name(input)?;
        let tag_lower = tag.to_ascii_lowercase();

        let mut attrs = Vec::new();
        while !input.peek(Token![>]) && !(input.peek(Token![/]) && input.peek2(Token![>])) {
            attrs.push(input.parse()?);
        }

        // Self-closing `<tag ... />`
        if input.peek(Token![/]) {
            let _slash: Token![/] = input.parse()?;
            let _gt: Token![>] = input.parse()?;
            return Ok(Self {
                tag: tag_lower,
                tag_span,
                attrs,
                children: Vec::new(),
            });
        }

        let _gt: Token![>] = input.parse()?;

        // Void HTML elements without `/>` (e.g., `<input type="text">`)
        if is_void_element(&tag_lower) {
            return Ok(Self {
                tag: tag_lower,
                tag_span,
                attrs,
                children: Vec::new(),
            });
        }

        let mut children = Vec::new();
        while !(input.peek(Token![<]) && input.peek2(Token![/])) {
            if input.is_empty() {
                return Err(syn::Error::new(
                    tag_span,
                    format!("unclosed `<{tag_lower}>` element; expected `</{tag_lower}>`"),
                ));
            }
            children.push(input.parse()?);
        }

        // Closing `</tag>`
        let _lt_close: Token![<] = input.parse()?;
        let _slash_close: Token![/] = input.parse()?;
        let (close_tag, close_span) = parse_html_name(input)?;
        let close_lower = close_tag.to_ascii_lowercase();
        let _gt_close: Token![>] = input.parse()?;

        if close_lower != tag_lower {
            return Err(syn::Error::new(
                close_span,
                format!("mismatched closing tag `</{close_lower}>`; expected `</{tag_lower}>`"),
            ));
        }

        Ok(Self {
            tag: tag_lower,
            tag_span,
            attrs,
            children,
        })
    }
}

impl Parse for RsxNode {
    fn parse(input: ParseStream<'_>) -> Result<Self> {
        if input.peek(Token![<]) {
            Ok(Self::Element(input.parse()?))
        } else if input.peek(LitStr) {
            Ok(Self::Text(input.parse()?))
        } else if input.peek(Token![if]) {
            let _if: Token![if] = input.parse()?;
            let cond = Expr::parse_without_eager_brace(input)?;
            let then_content;
            braced!(then_content in input);
            let then_branch = Box::new(then_content.parse()?);
            let else_branch = if input.peek(Token![else]) {
                let _else: Token![else] = input.parse()?;
                let else_content;
                braced!(else_content in input);
                Some(Box::new(else_content.parse()?))
            } else {
                None
            };
            Ok(Self::If(RsxIf {
                cond,
                then_branch,
                else_branch,
            }))
        } else if input.peek(Token![for]) {
            let _for: Token![for] = input.parse()?;
            let pat = syn::Pat::parse_single(input)?;
            let _in: Token![in] = input.parse()?;
            let iter = Expr::parse_without_eager_brace(input)?;
            let body_content;
            braced!(body_content in input);
            let body = Box::new(body_content.parse()?);
            Ok(Self::For(RsxFor { pat, iter, body }))
        } else if input.peek(syn::token::Brace) {
            let content;
            let brace = braced!(content in input);
            let expr: Expr = content.parse()?;
            let span = expr.span().join(brace.span.join()).unwrap_or(expr.span());
            Ok(Self::Expr(RsxExpr { expr, span }))
        } else {
            Err(input
                .error("expected HTML element `<tag>`, string literal, `{expr}`, `if`, or `for`"))
        }
    }
}
