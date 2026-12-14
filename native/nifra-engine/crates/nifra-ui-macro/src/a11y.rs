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
    // Document structure roles (WAI-ARIA 1.2)
    "application",
    "article",
    "blockquote",
    "caption",
    "cell",
    "code",
    "columnheader",
    "definition",
    "deletion",
    "directory",
    "document",
    "emphasis",
    "feed",
    "figure",
    "generic",
    "grid",
    "group",
    "heading",
    "img",
    "insertion",
    "list",
    "listitem",
    "math",
    "meter",
    "none",
    "note",
    "paragraph",
    "presentation",
    "row",
    "rowgroup",
    "rowheader",
    "strong",
    "subscript",
    "superscript",
    "table",
    "term",
    "time",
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
                if static_attr_value(el, "aria-hidden").as_deref() == Some("true")
                    || find_attr(el, "hidden").is_some()
                {
                    continue;
                }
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

#[derive(Copy, Clone)]
struct CheckCtx<'a> {
    interactive_ancestor: Option<&'a str>,
    inside_label: bool,
    label_for_ids: &'a [String],
}

fn collect_label_for_ids(node: &RsxNode, out: &mut Vec<String>) {
    match node {
        RsxNode::Element(el) => {
            if el.tag == "label" {
                if let Some(target) = static_attr_value(el, "for") {
                    if !target.trim().is_empty() {
                        out.push(target);
                    }
                }
            }
            for child in &el.children {
                collect_label_for_ids(child, out);
            }
        }
        RsxNode::If(if_node) => {
            collect_label_for_ids(&if_node.then_branch, out);
            if let Some(else_branch) = &if_node.else_branch {
                collect_label_for_ids(else_branch, out);
            }
        }
        RsxNode::For(for_node) => collect_label_for_ids(&for_node.body, out),
        _ => {}
    }
}

/// Validates an RSX node tree against compile-time accessibility invariants.
pub fn validate_a11y(node: &RsxNode) -> Result<()> {
    let mut label_for_ids = Vec::new();
    collect_label_for_ids(node, &mut label_for_ids);
    validate_node(
        node,
        CheckCtx {
            interactive_ancestor: None,
            inside_label: false,
            label_for_ids: &label_for_ids,
        },
    )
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

    // 5. Non-hidden/non-button `<input>` must be labeled via enclosing `<label>`, matching `<label for>`,
    //    `aria-label`/`aria-labelledby`/`title`, or explicit `data-nifra-external-label` escape hatch.
    if el.tag == "input" {
        let input_type = static_attr_value(el, "type")
            .unwrap_or_else(|| "text".into())
            .to_ascii_lowercase();
        let self_labeled = matches!(
            input_type.as_str(),
            "hidden" | "submit" | "reset" | "button" | "image"
        );
        let has_matching_label = static_attr_value(el, "id")
            .is_some_and(|id| ctx.label_for_ids.iter().any(|for_id| for_id == &id));
        let has_external_label = find_attr(el, "data-nifra-external-label").is_some();
        if !self_labeled
            && !ctx.inside_label
            && !has_matching_label
            && !has_external_label
            && !has_accessible_name_attr(el)
        {
            return Err(Error::new(
                el.tag_span,
                "a11y: `<input>` must be wrapped in `<label>`, paired with `<label for=...>`, set `aria-label`/`aria-labelledby`/`title`, or mark `data-nifra-external-label`",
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
        label_for_ids: ctx.label_for_ids,
    };

    for child in &el.children {
        validate_node(child, next_ctx)?;
    }
    Ok(())
}
