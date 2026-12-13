//! End-to-end integration test invoking the `nifra_ui_macro::template!` and `view!` proc-macros
//! directly and feeding the compiled `TemplateSpec` into `MutationBuffer`.

use nifra_ui_dom::opcodes::{
    OP_CLONE_N, OP_MASK, OP_REG_TPL, OP_SHIFT, PATH_FIRST_CHILD, PATH_NEXT_SIBLING, PATH_PARENT,
    PATH_SAVE_SLOT,
};
use nifra_ui_dom::{MutationBuffer, TemplateSpec, NODE_NULL, NODE_ROOT};
use nifra_ui_macro::{template, view};

#[test]
fn template_macro_expands_into_const_template_spec_and_registers_in_buffer() {
    const ROW: TemplateSpec = template! {
        <tr class="row" class:danger={selected}>
            <td>{id}</td>
            <td>{label}</td>
        </tr>
    };

    assert_eq!(ROW.html, r#"<tr class="row"><td> </td><td> </td></tr>"#);
    assert_eq!(ROW.stride, 3);
    assert_eq!(ROW.interned, &["danger"]);
    assert_eq!(
        ROW.path,
        &[
            PATH_FIRST_CHILD,
            PATH_SAVE_SLOT,
            PATH_FIRST_CHILD,
            PATH_FIRST_CHILD,
            PATH_SAVE_SLOT,
            PATH_PARENT,
            PATH_NEXT_SIBLING,
            PATH_FIRST_CHILD,
            PATH_SAVE_SLOT,
        ]
    );

    let mut buf = MutationBuffer::new();
    buf.reg_template(0, ROW.html, ROW.path);
    buf.clone_n(NODE_ROOT, 0, ROW.stride, NODE_NULL, 10, 1000);

    let ops = buf.ops();
    assert_eq!(ops[0] & OP_MASK, OP_REG_TPL);
    assert_eq!(ops[3] & OP_MASK, OP_CLONE_N);
    assert_eq!(ops[3] >> OP_SHIFT, NODE_ROOT);
    assert_eq!(ops[7], 1000);
}

#[test]
fn view_macro_returns_template_spec_and_evaluated_bindings() {
    let count = 42i32;
    let is_open = true;
    let (spec, (aria_open, text_val)) = view! {
        <button aria-expanded={is_open}>{count}</button>
    };

    assert_eq!(spec.html, "<button> </button>");
    assert_eq!(spec.stride, 2);
    assert_eq!(spec.interned, &["aria-expanded"]);
    assert!(aria_open);
    assert_eq!(text_val, 42);
}

#[test]
fn template_preserves_dom_boundaries_between_adjacent_text_children() {
    const MIXED: TemplateSpec = template! {
        <p>{a} " and " {b}</p>
    };

    assert_eq!(MIXED.html, "<p> <!----> and <!----> </p>");
    assert_eq!(MIXED.stride, 3);
    assert_eq!(
        MIXED.path,
        &[
            PATH_FIRST_CHILD,  // p
            PATH_SAVE_SLOT,    // slot 0: p
            PATH_FIRST_CHILD,  // text(a)
            PATH_SAVE_SLOT,    // slot 1: a
            PATH_NEXT_SIBLING, // comment separator
            PATH_NEXT_SIBLING, // text(" and ")
            PATH_NEXT_SIBLING, // comment separator
            PATH_NEXT_SIBLING, // text(b)
            PATH_SAVE_SLOT,    // slot 2: b
        ]
    );
}

#[test]
fn view_supports_heterogeneous_conditional_branches_and_custom_elements() {
    let is_open = true;
    let status = "Active";
    let (spec, (branch,)) = view! {
        <section>
            if is_open {
                <p>{status}</p>
            } else {
                <p>"Closed"</p>
            }
        </section>
    };
    assert_eq!(spec.html, "<section><!----></section>");
    assert!(branch.is_ok());

    const CUSTOM: TemplateSpec = template! {
        <chart-2d role="strong">"Important"</chart-2d>
    };
    assert_eq!(
        CUSTOM.html,
        r#"<chart-2d role="strong">Important</chart-2d>"#
    );
}
