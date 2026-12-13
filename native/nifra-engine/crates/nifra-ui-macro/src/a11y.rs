//! Compile-time WAI-ARIA & WCAG accessibility validator for RSX trees.
//!
//! Runs during `cargo check` / `nifra check` with zero runtime cost.

use syn::{Error, Result};

use crate::ast::{AttrKind, AttrValue, RsxAttr, RsxElement, RsxNode};

const VALID_ROLES: &[&str] = &[
    // Landmark roles
    "banner",
    "complementary",
    "contentinfo",
    "form",
    "main",
    "navigation",
    "region",
    "search",
    // Widget roles
    "alert",
    "alertdialog",
    "button",
    "checkbox",
    "combobox",
    "dialog",
    "gridcell",
    "link",
    "listbox",
    "log",
    "marquee",
    "menu",
    "menubar",
    "menuitem",
    "menuitemcheckbox",
    "menuitemradio",
    "option",
    "progressbar",
    "radio",
    "radiogroup",
    "scrollbar",
    "searchbox",
    "separator",
    "slider",
    "spinbutton",
    "status",
    "switch",
    "tab",
    "tablist",
    "tabpanel",
    "textbox",
    "timer",
    "tooltip",
    "tree",
    "treegrid",
    "treeitem",
    // Document structure roles
    "application",
    "article",
    "cell",
    "columnheader",
    "definition",
    "directory",
    "document",
    "feed",
    "figure",
    "grid",
    "group",
    "heading",
    "img",
    "list",
    "listitem",
    "math",
    "none",
    "note",
    "presentation",
    "row",
    "rowgroup",
    "rowheader",
    "table",
    "term",
    "toolbar",
];

const VALID_ARIA_ATTRS: &[&str] = &[
    "aria-activedescendant",
    "aria-atomic",
    "aria-autocomplete",
    "aria-braillelabel",
    "aria-brailleroledescription",
    "aria-busy",
    "aria-checked",
    "aria-colcount",
    "aria-colindex",
    "aria-colindextext",
    "aria-colspan",
    "aria-controls",
    "aria-current",
    "aria-describedby",
    "aria-description",
    "aria-details",
    "aria-disabled",
    "aria-dropeffect",
    "aria-errormessage",
    "aria-expanded",
    "aria-flowto",
    "aria-grabbed",
    "aria-haspopup",
    "aria-hidden",
    "aria-invalid",
    "aria-keyshortcuts",
    "aria-label",
    "aria-labelledby",
    "aria-level",
    "aria-live",
    "aria-modal",
    "aria-multiline",
    "aria-multiselectable",
    "aria-orientation",
    "aria-owns",
    "aria-placeholder",
    "aria-posinset",
    "aria-pressed",
    "aria-readonly",
    "aria-relevant",
    "aria-required",
    "aria-roledescription",
    "aria-rowcount",
    "aria-rowindex",
    "aria-rowindextext",
    "aria-rowspan",
    "aria-selected",
    "aria-setsize",
    "aria-sort",
    "aria-valuemax",
    "aria-valuemin",
    "aria-valuenow",
    "aria-valuetext",
];

fn is_interactive_tag(tag: &str) -> bool {
    matches!(
        tag,
        "a" | "button" | "input" | "select" | "textarea" | "summary"
    )
}

fn find_attr<'a>(el: &'a RsxElement, name: &str) -> Option<&'a RsxAttr> {
    el.attrs.iter().find(|a| match &a.kind {
        AttrKind::Standard(n) => n.eq_ignore_ascii_case(name),
        _ => false,
    })
}

fn static_attr_value(el: &RsxElement, name: &str) -> Option<String> {
    match find_attr(el, name) {
        Some(RsxAttr {
            value: AttrValue::Static(lit),
            ..
        }) => Some(lit.value()),
        _ => None,
    }
}

fn has_accessible_name_attr(el: &RsxElement) -> bool {
    find_attr(el, "aria-label").is_some()
        || find_attr(el, "aria-labelledby").is_some()
        || find_attr(el, "title").is_some()
}

fn has_accessible_content(children: &[RsxNode]) -> bool {
    for child in children {
        match child {
            RsxNode::Text(lit) if !lit.value().trim().is_empty() => return true,
            RsxNode::Expr(_) => return true,
            RsxNode::If(node) => {
                if has_accessible_content(core::slice::from_ref(&node.then_branch)) {
                    return true;
                }
            }
            RsxNode::For(_) => return true,
            RsxNode::Element(el) => {
                if el.tag == "img" {
                    if let Some(alt) = static_attr_value(el, "alt") {
                        if !alt.trim().is_empty() {
                            return true;
                        }
                    } else if find_attr(el, "alt").is_some() {
                        // Dynamic alt expression
                        return true;
                    }
                }
                if has_accessible_name_attr(el) || has_accessible_content(&el.children) {
                    return true;
                }
            }
            RsxNode::Text(_) => {}
        }
    }
    false
}

#[derive(Copy, Clone, Default)]
struct CheckCtx<'a> {
    interactive_ancestor: Option<&'a str>,
    inside_label: bool,
}

/// Validates an RSX node tree against compile-time accessibility invariants.
pub fn validate_a11y(node: &RsxNode) -> Result<()> {
    validate_node(node, CheckCtx::default())
}

fn validate_node(node: &RsxNode, ctx: CheckCtx<'_>) -> Result<()> {
    match node {
        RsxNode::If(if_node) => {
            validate_node(&if_node.then_branch, ctx)?;
            if let Some(else_branch) = &if_node.else_branch {
                validate_node(else_branch, ctx)?;
            }
            return Ok(());
        }
        RsxNode::For(for_node) => {
            return validate_node(&for_node.body, ctx);
        }
        RsxNode::Element(_) => {}
        _ => return Ok(()),
    }
    let RsxNode::Element(el) = node else {
        return Ok(());
    };

    // 1. Validate static `role` values and `aria-*` attribute names.
    for attr in &el.attrs {
        if let AttrKind::Standard(name) = &attr.kind {
            let lower = name.to_ascii_lowercase();
            if lower.starts_with("aria-") && !VALID_ARIA_ATTRS.contains(&lower.as_str()) {
                return Err(Error::new(
                    attr.span,
                    format!("a11y: unknown WAI-ARIA attribute `{name}`"),
                ));
            }
            if lower == "role" {
                if let AttrValue::Static(lit) = &attr.value {
                    for role in lit.value().split_whitespace() {
                        if !VALID_ROLES.contains(&role) {
                            return Err(Error::new(
                                lit.span(),
                                format!("a11y: invalid WAI-ARIA role `{role}`"),
                            ));
                        }
                    }
                }
            }
        }
    }

    // 2. No nested interactive elements (e.g., `<button>` inside `<a>`).
    if is_interactive_tag(&el.tag) {
        if let Some(ancestor) = ctx.interactive_ancestor {
            return Err(Error::new(
                el.tag_span,
                format!(
                    "a11y: interactive element `<{}>` cannot be nested inside `<{ancestor}>`",
                    el.tag
                ),
            ));
        }
    }

    // 3. `<img>` must have `alt` (unless explicitly decorative via `aria-hidden="true"` or presentation role).
    if el.tag == "img" {
        let hidden = static_attr_value(el, "aria-hidden").as_deref() == Some("true");
        let role = static_attr_value(el, "role");
        let decorative = hidden || matches!(role.as_deref(), Some("presentation") | Some("none"));
        if !decorative && find_attr(el, "alt").is_none() {
            return Err(Error::new(
                el.tag_span,
                "a11y: `<img>` must include an `alt` attribute (use `alt=\"\"` for decorative images)",
            ));
        }
    }

    // 4. `<button>` and `<a>` must have an accessible name (text/expr content or aria-label/labelledby/title).
    if matches!(el.tag.as_str(), "button" | "a")
        && !has_accessible_name_attr(el)
        && !has_accessible_content(&el.children)
    {
        return Err(Error::new(
            el.tag_span,
            format!(
                "a11y: `<{}>` has no accessible name; add text content or `aria-label`",
                el.tag
            ),
        ));
    }

    // 5. Non-hidden/non-button `<input>` must be labeled via enclosing `<label>`, `id`, or `aria-label`/`aria-labelledby`/`title`.
    if el.tag == "input" {
        let input_type = static_attr_value(el, "type")
            .unwrap_or_else(|| "text".into())
            .to_ascii_lowercase();
        let self_labeled = matches!(
            input_type.as_str(),
            "hidden" | "submit" | "reset" | "button" | "image"
        );
        if !self_labeled
            && !ctx.inside_label
            && find_attr(el, "id").is_none()
            && !has_accessible_name_attr(el)
        {
            return Err(Error::new(
                el.tag_span,
                "a11y: `<input>` must have an `id` (for `<label for>`), be wrapped in `<label>`, or set `aria-label`",
            ));
        }
    }

    // 6. Clickable non-interactive elements (`<div>` / `<span>` with `on:click`) must carry keyboard semantics.
    if matches!(el.tag.as_str(), "div" | "span") {
        let has_click = el
            .attrs
            .iter()
            .any(|a| matches!(&a.kind, AttrKind::Event(ev) if ev == "click"));
        if has_click && (find_attr(el, "role").is_none() || find_attr(el, "tabindex").is_none()) {
            return Err(Error::new(
                el.tag_span,
                format!(
                    "a11y: clickable `<{}>` is not keyboard-accessible; use `<button>` or add both `role` and `tabindex`",
                    el.tag
                ),
            ));
        }
    }

    let next_ctx = CheckCtx {
        interactive_ancestor: if is_interactive_tag(&el.tag) {
            Some(el.tag.as_str())
        } else {
            ctx.interactive_ancestor
        },
        inside_label: ctx.inside_label || el.tag == "label",
    };

    for child in &el.children {
        validate_node(child, next_ctx)?;
    }
    Ok(())
}
