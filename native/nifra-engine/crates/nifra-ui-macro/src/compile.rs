//! Static/dynamic template splitter and DOM path-walk bytecode compiler.
//!
//! Produces:
//! - A pure static HTML string (safe for `<template>.innerHTML`, auto-escaped).
//! - Minimal `PATH_FIRST_CHILD` (0) / `PATH_NEXT_SIBLING` (1) / `PATH_PARENT` (2) /
//!   `PATH_SAVE_SLOT` (3) bytecode matching `packages/web-rust/src/bridge.ts`.
//! - Indexed dynamic bindings and deduplicated interned attribute/class/style names.

use syn::{Error, Expr, Result};

use crate::ast::{is_void_element, AttrKind, AttrValue, RsxElement, RsxNode};

pub const PATH_FIRST_CHILD: u8 = 0;
pub const PATH_NEXT_SIBLING: u8 = 1;
pub const PATH_PARENT: u8 = 2;
pub const PATH_SAVE_SLOT: u8 = 3;

// Variants are populated by the RSX compiler for codegen and future view! expansion.
#[allow(dead_code)]
pub enum BindingKind {
    Text,
    Attr(String),
    BoolProp(String),
    ClassToggle(String),
    Style(String),
    Event(u8),
    Conditional {
        then_tpl: Box<CompiledTemplate>,
        else_tpl: Option<Box<CompiledTemplate>>,
    },
    Loop {
        pat: syn::Pat,
        body_tpl: Box<CompiledTemplate>,
    },
}

pub struct DynamicBinding {
    // Exposed to downstream macro codegen passes.
    #[allow(dead_code)]
    pub slot: u16,
    // Exposed to downstream macro codegen passes.
    #[allow(dead_code)]
    pub kind: BindingKind,
    pub expr: Expr,
}

pub struct CompiledTemplate {
    pub html: String,
    pub path: Vec<u8>,
    pub stride: u16,
    pub bindings: Vec<DynamicBinding>,
    pub interned: Vec<String>,
}

impl core::fmt::Debug for CompiledTemplate {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("CompiledTemplate")
            .field("html", &self.html)
            .field("path", &self.path)
            .field("stride", &self.stride)
            .field("interned", &self.interned)
            .finish()
    }
}

fn event_name_to_id(name: &str) -> Option<u8> {
    match name {
        "click" => Some(0),
        "input" => Some(1),
        "change" => Some(2),
        "submit" => Some(3),
        "keydown" => Some(4),
        "focusin" => Some(5),
        "focusout" => Some(6),
        "pointerdown" => Some(7),
        _ => None,
    }
}

fn escape_html_text(input: &str, out: &mut String) {
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

fn escape_html_attr(input: &str, out: &mut String) {
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(ch),
        }
    }
}

fn element_has_dynamic_attr(el: &RsxElement) -> bool {
    el.attrs.iter().any(|a| {
        matches!(
            (&a.kind, &a.value),
            (AttrKind::Standard(_), AttrValue::Dynamic(_))
                | (
                    AttrKind::Event(_)
                        | AttrKind::ClassToggle(_)
                        | AttrKind::Style(_)
                        | AttrKind::Prop(_),
                    _,
                )
        )
    })
}

fn subtree_has_dynamic(node: &RsxNode) -> bool {
    match node {
        RsxNode::Text(_) => false,
        RsxNode::Expr(_) | RsxNode::If(_) | RsxNode::For(_) => true,
        RsxNode::Element(el) => {
            element_has_dynamic_attr(el) || el.children.iter().any(subtree_has_dynamic)
        }
    }
}

struct Compiler {
    html: String,
    path: Vec<u8>,
    stride: u16,
    bindings: Vec<DynamicBinding>,
    interned: Vec<String>,
}

impl Compiler {
    fn intern(&mut self, s: &str) {
        if !s.is_empty() && !self.interned.iter().any(|e| e == s) {
            self.interned.push(s.to_string());
        }
    }

    fn alloc_slot(&mut self) -> u16 {
        let slot = self.stride;
        self.stride += 1;
        self.path.push(PATH_SAVE_SLOT);
        slot
    }

    /// Compiles a node assuming the JS walker is currently positioned AT `node`.
    /// When this returns, the JS walker is guaranteed to be positioned back AT `node`.
    fn compile_node(&mut self, node: &RsxNode, is_root: bool) -> Result<()> {
        match node {
            RsxNode::Text(lit) => {
                escape_html_text(&lit.value(), &mut self.html);
                Ok(())
            }
            RsxNode::Expr(expr_node) => {
                // Single-space placeholder ensures the browser creates a real Text node here.
                self.html.push(' ');
                let slot = self.alloc_slot();
                self.bindings.push(DynamicBinding {
                    slot,
                    kind: BindingKind::Text,
                    expr: expr_node.expr.clone(),
                });
                Ok(())
            }
            RsxNode::If(if_node) => {
                self.html.push_str("<!---->");
                let slot = self.alloc_slot();
                let then_tpl = Box::new(compile_template(&if_node.then_branch)?);
                let else_tpl = match &if_node.else_branch {
                    Some(eb) => Some(Box::new(compile_template(eb)?)),
                    None => None,
                };
                self.bindings.push(DynamicBinding {
                    slot,
                    kind: BindingKind::Conditional { then_tpl, else_tpl },
                    expr: if_node.cond.clone(),
                });
                Ok(())
            }
            RsxNode::For(for_node) => {
                self.html.push_str("<!---->");
                let slot = self.alloc_slot();
                let body_tpl = Box::new(compile_template(&for_node.body)?);
                self.bindings.push(DynamicBinding {
                    slot,
                    kind: BindingKind::Loop {
                        pat: for_node.pat.clone(),
                        body_tpl,
                    },
                    expr: for_node.iter.clone(),
                });
                Ok(())
            }
            RsxNode::Element(el) => {
                // Always save slot 0 for the template root element (needed by OP_INSERT_BEFORE /
                // OP_REMOVE / keyed list reconciliation) OR any element with dynamic bindings.
                let needs_slot = is_root || element_has_dynamic_attr(el);
                let el_slot = if needs_slot {
                    Some(self.alloc_slot())
                } else {
                    None
                };

                self.html.push('<');
                self.html.push_str(&el.tag);

                for attr in &el.attrs {
                    let require_slot = || {
                        el_slot.ok_or_else(|| {
                            Error::new(
                                attr.span,
                                "internal compiler error: dynamic attribute element missing slot",
                            )
                        })
                    };
                    match (&attr.kind, &attr.value) {
                        (AttrKind::Standard(name), AttrValue::BoolTrue | AttrValue::Static(_)) => {
                            self.emit_static_attr(name, &attr.value);
                        }
                        (AttrKind::Standard(name), AttrValue::Dynamic(expr)) => {
                            self.intern(name);
                            self.bindings.push(DynamicBinding {
                                slot: require_slot()?,
                                kind: BindingKind::Attr(name.clone()),
                                expr: expr.clone(),
                            });
                        }
                        (AttrKind::Prop(name), AttrValue::Dynamic(expr)) => {
                            self.intern(name);
                            self.bindings.push(DynamicBinding {
                                slot: require_slot()?,
                                kind: BindingKind::BoolProp(name.clone()),
                                expr: expr.clone(),
                            });
                        }
                        (AttrKind::ClassToggle(cls), AttrValue::Dynamic(expr)) => {
                            self.intern(cls);
                            self.bindings.push(DynamicBinding {
                                slot: require_slot()?,
                                kind: BindingKind::ClassToggle(cls.clone()),
                                expr: expr.clone(),
                            });
                        }
                        (AttrKind::Style(prop), AttrValue::Dynamic(expr)) => {
                            self.intern(prop);
                            self.bindings.push(DynamicBinding {
                                slot: require_slot()?,
                                kind: BindingKind::Style(prop.clone()),
                                expr: expr.clone(),
                            });
                        }
                        (AttrKind::Event(ev_name), AttrValue::Dynamic(expr)) => {
                            let ev_id = event_name_to_id(ev_name).ok_or_else(|| {
                                Error::new(
                                    attr.span,
                                    format!(
                                        "unsupported delegated event `on:{ev_name}`; supported: click, input, change, submit, keydown, focusin, focusout, pointerdown"
                                    ),
                                )
                            })?;
                            self.bindings.push(DynamicBinding {
                                slot: require_slot()?,
                                kind: BindingKind::Event(ev_id),
                                expr: expr.clone(),
                            });
                        }
                        _ => {
                            return Err(Error::new(
                                attr.span,
                                "namespaced attributes (`on:`, `class:`, `style:`, `prop:`) require a `{expr}` value",
                            ));
                        }
                    }
                }

                self.html.push('>');

                if is_void_element(&el.tag) {
                    return Ok(());
                }

                // Browsers insert an implicit `<tbody>` around direct `<tr>` children of `<table>`,
                // shifting DOM child paths. Require an explicit `<tbody>` so paths stay exact.
                if el.tag == "table" {
                    for child in &el.children {
                        if let RsxNode::Element(child_el) = child {
                            if child_el.tag == "tr" {
                                return Err(Error::new(
                                    child_el.tag_span,
                                    "direct `<tr>` inside `<table>` is not allowed because browsers insert an implicit `<tbody>`; wrap rows in an explicit `<tbody>`",
                                ));
                            }
                        }
                    }
                }

                // Walk children: only emit DOM navigation instructions up to the LAST child that
                // contains any dynamic slot, skipping trailing static siblings completely!
                let last_dyn_child = el.children.iter().rposition(subtree_has_dynamic);
                let mut walked_down = false;
                let mut prev_was_text = false;

                for (idx, child) in el.children.iter().enumerate() {
                    let is_text = matches!(child, RsxNode::Text(_) | RsxNode::Expr(_));
                    let should_walk = last_dyn_child.is_some_and(|last| idx <= last);
                    if should_walk {
                        if prev_was_text && is_text {
                            // Insert a comment separator so HTML parsing keeps adjacent text
                            // children as distinct DOM Text nodes with stable sibling paths.
                            self.html.push_str("<!---->");
                            self.path.push(PATH_NEXT_SIBLING);
                        }
                        if !walked_down {
                            self.path.push(PATH_FIRST_CHILD);
                            walked_down = true;
                        } else {
                            self.path.push(PATH_NEXT_SIBLING);
                        }
                        self.compile_node(child, false)?;
                    } else {
                        // Static-only child after the last dynamic sibling: emit HTML only.
                        self.emit_static_html(child);
                    }
                    prev_was_text = is_text;
                }

                // Step back up to `el` if we descended into children.
                if walked_down {
                    self.path.push(PATH_PARENT);
                }

                self.html.push_str("</");
                self.html.push_str(&el.tag);
                self.html.push('>');
                Ok(())
            }
        }
    }

    fn emit_static_html(&mut self, node: &RsxNode) {
        match node {
            RsxNode::Text(lit) => escape_html_text(&lit.value(), &mut self.html),
            RsxNode::Expr(_) => self.html.push(' '),
            RsxNode::If(_) | RsxNode::For(_) => self.html.push_str("<!---->"),
            RsxNode::Element(el) => {
                self.html.push('<');
                self.html.push_str(&el.tag);
                for attr in &el.attrs {
                    if let AttrKind::Standard(name) = &attr.kind {
                        self.emit_static_attr(name, &attr.value);
                    }
                }
                self.html.push('>');
                if !is_void_element(&el.tag) {
                    for child in &el.children {
                        self.emit_static_html(child);
                    }
                    self.html.push_str("</");
                    self.html.push_str(&el.tag);
                    self.html.push('>');
                }
            }
        }
    }

    fn emit_static_attr(&mut self, name: &str, value: &AttrValue) {
        match value {
            AttrValue::BoolTrue => {
                self.html.push(' ');
                self.html.push_str(name);
            }
            AttrValue::Static(lit) => {
                self.html.push(' ');
                self.html.push_str(name);
                self.html.push_str("=\"");
                escape_html_attr(&lit.value(), &mut self.html);
                self.html.push('"');
            }
            AttrValue::Dynamic(_) => {}
        }
    }
}

/// Compiles a validated root RSX node into a static HTML template + path-walk bytecode.
pub fn compile_template(root: &RsxNode) -> Result<CompiledTemplate> {
    let mut compiler = Compiler {
        html: String::new(),
        path: Vec::new(),
        stride: 0,
        bindings: Vec::new(),
        interned: Vec::new(),
    };
    // The JS walker starts at the cloned DocumentFragment / SSR root container, so the first
    // step enters the root element (`firstChild`).
    compiler.path.push(PATH_FIRST_CHILD);
    compiler.compile_node(root, true)?;

    // Trim any trailing `PATH_PARENT` instructions at the very end of the path—nothing follows.
    while compiler.path.last() == Some(&PATH_PARENT) {
        compiler.path.pop();
    }

    Ok(CompiledTemplate {
        html: compiler.html,
        path: compiler.path,
        stride: compiler.stride,
        bindings: compiler.bindings,
        interned: compiler.interned,
    })
}
