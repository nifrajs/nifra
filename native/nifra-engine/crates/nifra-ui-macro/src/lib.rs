#![deny(unsafe_op_in_unsafe_fn, clippy::undocumented_unsafe_blocks)]
//! RSX `template!` and `view!` proc-macros with static/dynamic template splitting,
//! DOM path-walk bytecode compilation, and compile-time WAI-ARIA/WCAG accessibility checks.

mod a11y;
mod ast;
mod compile;

use proc_macro::TokenStream;
use proc_macro2::TokenStream as TokenStream2;
use quote::quote;

use crate::a11y::validate_a11y;
use crate::ast::RsxNode;
use crate::compile::{compile_template, CompiledTemplate};

fn expand_template(input: TokenStream2) -> syn::Result<CompiledTemplate> {
    let root: RsxNode = syn::parse2(input)?;
    validate_a11y(&root)?;
    compile_template(&root)
}

fn emit_template_spec(compiled: &CompiledTemplate) -> TokenStream2 {
    let html = &compiled.html;
    let path_bytes = &compiled.path;
    let stride = compiled.stride;
    let interned = &compiled.interned;

    quote! {
        ::nifra_ui_dom::TemplateSpec {
            html: #html,
            path: &[#(#path_bytes),*],
            stride: #stride,
            interned: &[#(#interned),*],
        }
    }
}

/// Compiles an RSX markup tree at compile time into a zero-overhead `nifra_ui_dom::TemplateSpec`,
/// enforcing WAI-ARIA/WCAG accessibility rules at compile time.
///
/// ```ignore
/// const ROW_TPL: TemplateSpec = template! {
///     <tr class="row"><td>{id}</td><td>{label}</td></tr>
/// };
/// ```
#[proc_macro]
pub fn template(input: TokenStream) -> TokenStream {
    match expand_template(input.into()) {
        Ok(compiled) => emit_template_spec(&compiled).into(),
        Err(err) => err.to_compile_error().into(),
    }
}

fn emit_view_expr(compiled: &CompiledTemplate) -> TokenStream2 {
    let spec = emit_template_spec(compiled);
    let bindings: Vec<TokenStream2> = compiled
        .bindings
        .iter()
        .map(|b| match &b.kind {
            crate::compile::BindingKind::Conditional { then_tpl, else_tpl } => {
                let cond = &b.expr;
                let then_view = emit_view_expr(then_tpl);
                match else_tpl {
                    Some(eb) => {
                        let else_view = emit_view_expr(eb);
                        quote! { if #cond { ::core::result::Result::Ok(#then_view) } else { ::core::result::Result::Err(#else_view) } }
                    }
                    None => quote! { if #cond { ::core::option::Option::Some(#then_view) } else { ::core::option::Option::None } },
                }
            }
            crate::compile::BindingKind::Loop { pat, body_tpl } => {
                let iter = &b.expr;
                let body_view = emit_view_expr(body_tpl);
                quote! {
                    ::core::iter::IntoIterator::into_iter(#iter).map(|#pat| #body_view)
                }
            }
            _ => {
                let expr = &b.expr;
                quote! { #expr }
            }
        })
        .collect();
    quote! {
        (#spec, (#(#bindings,)*))
    }
}

/// Compiles an RSX markup tree into a `(TemplateSpec, bindings)` view expression while running
/// all compile-time accessibility checks.
#[proc_macro]
pub fn view(input: TokenStream) -> TokenStream {
    match expand_template(input.into()) {
        Ok(compiled) => emit_view_expr(&compiled).into(),
        Err(err) => err.to_compile_error().into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compile::{
        BindingKind, PATH_FIRST_CHILD, PATH_NEXT_SIBLING, PATH_PARENT, PATH_SAVE_SLOT,
    };

    #[test]
    fn compiles_table_row_template_and_exact_path_bytecode() {
        let compiled = expand_template(quote! {
            <tr class="row" class:danger={is_selected}>
                <td>{id}</td>
                <td>{label}</td>
            </tr>
        })
        .expect("valid RSX must compile");

        assert_eq!(
            compiled.html,
            r#"<tr class="row"><td> </td><td> </td></tr>"#
        );
        assert_eq!(compiled.stride, 3);
        assert_eq!(compiled.interned, vec!["danger"]);
        assert_eq!(
            compiled.path,
            vec![
                PATH_FIRST_CHILD,  // tr
                PATH_SAVE_SLOT,    // slot 0: tr
                PATH_FIRST_CHILD,  // td1
                PATH_FIRST_CHILD,  // text1
                PATH_SAVE_SLOT,    // slot 1: id text
                PATH_PARENT,       // td1
                PATH_NEXT_SIBLING, // td2
                PATH_FIRST_CHILD,  // text2
                PATH_SAVE_SLOT,    // slot 2: label text
            ]
        );
        assert_eq!(compiled.bindings.len(), 3);
        assert!(
            matches!(compiled.bindings[0].kind, BindingKind::ClassToggle(ref c) if c == "danger")
        );
        assert_eq!(compiled.bindings[0].slot, 0);
        assert!(matches!(compiled.bindings[1].kind, BindingKind::Text));
        assert_eq!(compiled.bindings[1].slot, 1);
        assert!(matches!(compiled.bindings[2].kind, BindingKind::Text));
        assert_eq!(compiled.bindings[2].slot, 2);
    }

    #[test]
    fn skips_trailing_static_siblings_in_path_bytecode() {
        let compiled = expand_template(quote! {
            <button on:click={on_click}>
                <span>{count}</span>
                <span>" static suffix"</span>
            </button>
        })
        .expect("valid button must compile");

        assert_eq!(
            compiled.html,
            "<button><span> </span><span> static suffix</span></button>"
        );
        assert_eq!(compiled.stride, 2);
        // Must NOT emit PATH_NEXT_SIBLING for the trailing static <span>!
        assert_eq!(
            compiled.path,
            vec![
                PATH_FIRST_CHILD, // button
                PATH_SAVE_SLOT,   // slot 0: button
                PATH_FIRST_CHILD, // span 1
                PATH_FIRST_CHILD, // text 1
                PATH_SAVE_SLOT,   // slot 1: count text
            ]
        );
    }

    #[test]
    fn escapes_static_text_and_attributes() {
        let compiled = expand_template(quote! {
            <p title="a \"quote\" & <tag>">"2 < 3 & 4 > 1"</p>
        })
        .expect("escaped HTML must compile");
        assert_eq!(
            compiled.html,
            r#"<p title="a &quot;quote&quot; &amp; &lt;tag&gt;">2 &lt; 3 &amp; 4 &gt; 1</p>"#
        );
    }

    #[test]
    fn a11y_rejects_img_without_alt_and_accepts_decorative_or_alt() {
        let err = expand_template(quote! { <img src="/logo.png" /> }).unwrap_err();
        assert!(err.to_string().contains("must include an `alt` attribute"));

        // Decorative image with empty alt is allowed.
        assert!(expand_template(quote! { <img src="/bg.png" alt="" /> }).is_ok());
        // Decorative image with aria-hidden="true" is allowed.
        assert!(expand_template(quote! { <img src="/bg.png" aria-hidden="true" /> }).is_ok());
    }

    #[test]
    fn a11y_rejects_unlabeled_icon_button_and_accepts_aria_label() {
        let err = expand_template(quote! {
            <button on:click={close}><span aria-hidden="true"></span></button>
        })
        .unwrap_err();
        assert!(err.to_string().contains("has no accessible name"));

        assert!(expand_template(quote! {
            <button aria-label="Close dialog" on:click={close}><span aria-hidden="true"></span></button>
        })
        .is_ok());
    }

    #[test]
    fn a11y_rejects_nested_interactive_elements() {
        let err = expand_template(quote! {
            <a href="/home"><button>"Go"</button></a>
        })
        .unwrap_err();
        assert!(err.to_string().contains("cannot be nested inside `<a>`"));
    }

    #[test]
    fn a11y_rejects_invalid_aria_attr_and_invalid_role() {
        let err1 = expand_template(quote! {
            <button aria-lable="Save">"Save"</button>
        })
        .unwrap_err();
        assert!(err1.to_string().contains("unknown WAI-ARIA attribute"));

        let err2 = expand_template(quote! {
            <div role="buton">"Fake"</div>
        })
        .unwrap_err();
        assert!(err2.to_string().contains("invalid WAI-ARIA role"));
    }

    #[test]
    fn a11y_rejects_unlabeled_input_and_accepts_label_wrapper_or_matching_for() {
        let err = expand_template(quote! {
            <input type="email" />
        })
        .unwrap_err();
        assert!(err
            .to_string()
            .contains("`<input>` must be wrapped in `<label>`"));

        // Bare `id` without a matching `<label for=...>` must be rejected.
        let err_bare_id = expand_template(quote! {
            <input id="email" type="email" />
        })
        .unwrap_err();
        assert!(err_bare_id
            .to_string()
            .contains("`<input>` must be wrapped in `<label>`"));

        assert!(expand_template(quote! {
            <label>"Email"<input type="email" /></label>
        })
        .is_ok());
        assert!(expand_template(quote! {
            <div><label for="email">"Email"</label><input id="email" type="email" /></div>
        })
        .is_ok());
        assert!(expand_template(quote! {
            <input id="email" type="email" data-nifra-external-label />
        })
        .is_ok());
    }

    #[test]
    fn a11y_rejects_clickable_div_without_role_and_tabindex() {
        let err = expand_template(quote! {
            <div on:click={select}>"Row"</div>
        })
        .unwrap_err();
        assert!(err.to_string().contains("not keyboard-accessible"));

        assert!(expand_template(quote! {
            <div role="button" tabindex="0" on:click={select}>"Row"</div>
        })
        .is_ok());
    }

    #[test]
    fn compiles_reactive_if_else_and_for_blocks_with_a11y_checks() {
        let compiled = expand_template(quote! {
            <section>
                if is_open {
                    <p>{status}</p>
                } else {
                    <p>"Closed"</p>
                }
                <ul>
                    for item in items {
                        <li>{item}</li>
                    }
                </ul>
            </section>
        })
        .expect("if/else and for blocks must compile");

        assert_eq!(compiled.html, "<section><!----><ul><!----></ul></section>");
        assert_eq!(compiled.bindings.len(), 2);
        assert!(matches!(
            compiled.bindings[0].kind,
            BindingKind::Conditional {
                else_tpl: Some(_),
                ..
            }
        ));
        assert!(matches!(
            compiled.bindings[1].kind,
            BindingKind::Loop { .. }
        ));

        let bad_if = expand_template(quote! {
            <div>
                if show {
                    <img src="/x.png" />
                }
            </div>
        })
        .unwrap_err();
        assert!(bad_if
            .to_string()
            .contains("must include an `alt` attribute"));

        let bad_for = expand_template(quote! {
            <ul>
                for row in rows {
                    <li><button on:click={del}><span aria-hidden="true"></span></button></li>
                }
            </ul>
        })
        .unwrap_err();
        assert!(bad_for.to_string().contains("has no accessible name"));
    }
}
