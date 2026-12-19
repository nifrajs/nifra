//! Zero-copy external `Buffer` / `Uint32Array` slab helpers for N-API.

use std::ffi::c_void;
use std::sync::Arc;

use napi::bindgen_prelude::*;
use napi::{sys, NapiRaw};

use crate::slab::SharedSlab;

unsafe extern "C" fn drop_slab_arc(_env: sys::napi_env, _data: *mut c_void, hint: *mut c_void) {
    if !hint.is_null() {
        // SAFETY: `hint` was produced by `Arc::into_raw`.
        unsafe { drop(Arc::from_raw(hint.cast::<SharedSlab>())) };
    }
}

pub(crate) fn set_raw_prop(
    env: Env,
    obj: &mut Object,
    name: &str,
    val: sys::napi_value,
) -> Result<()> {
    let cname = std::ffi::CString::new(name).map_err(|_| Error::from_reason("bad prop name"))?;
    // SAFETY: `obj` and `val` are valid N-API values in `env`.
    let rc = unsafe { sys::napi_set_named_property(env.raw(), obj.raw(), cname.as_ptr(), val) };
    if rc != sys::Status::napi_ok {
        return Err(Error::from_reason("napi_set_named_property failed"));
    }
    Ok(())
}

pub(crate) fn slab_to_buffer_raw(env: Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)).cast_mut().cast::<c_void>();
    let mut raw_buf = std::ptr::null_mut();
    // SAFETY: `slab` stays alive until GC invokes `drop_slab_arc`.
    let rc = unsafe {
        sys::napi_create_external_buffer(
            env.raw(),
            slab.len(),
            slab.as_mut_ptr().cast(),
            Some(drop_slab_arc),
            hint,
            &mut raw_buf,
        )
    };
    if rc != sys::Status::napi_ok {
        // SAFETY: Reclaim leaked `Arc` on N-API error.
        unsafe { drop(Arc::from_raw(hint.cast::<SharedSlab>())) };
        return Err(Error::from_reason("napi_create_external_buffer failed"));
    }
    Ok(raw_buf)
}

pub(crate) fn slab_to_u32_array_raw(env: Env, slab: &Arc<SharedSlab>) -> Result<sys::napi_value> {
    let hint = Arc::into_raw(Arc::clone(slab)).cast_mut().cast::<c_void>();
    let mut ab = std::ptr::null_mut();
    // SAFETY: `slab` stays alive until GC invokes `drop_slab_arc`.
    let rc = unsafe {
        sys::napi_create_external_arraybuffer(
            env.raw(),
            slab.as_mut_ptr().cast(),
            slab.len(),
            Some(drop_slab_arc),
            hint,
            &mut ab,
        )
    };
    if rc != sys::Status::napi_ok {
        // SAFETY: Reclaim leaked `Arc` on N-API error.
        unsafe { drop(Arc::from_raw(hint.cast::<SharedSlab>())) };
        return Err(Error::from_reason(
            "napi_create_external_arraybuffer failed",
        ));
    }
    let mut ta = std::ptr::null_mut();
    // SAFETY: `ab` is a valid ArrayBuffer whose byte length is a multiple of 4.
    let rc = unsafe {
        sys::napi_create_typedarray(
            env.raw(),
            sys::TypedarrayType::uint32_array,
            slab.len() / 4,
            ab,
            0,
            &mut ta,
        )
    };
    if rc != sys::Status::napi_ok {
        return Err(Error::from_reason("napi_create_typedarray failed"));
    }
    Ok(ta)
}

pub(crate) fn build_shared_buffers_obj(
    env: Env,
    in_meta: &Arc<SharedSlab>,
    in_data: &Arc<SharedSlab>,
    out_meta: &Arc<SharedSlab>,
    out_data: &Arc<SharedSlab>,
) -> Result<Object> {
    let mut obj = env.create_object()?;
    set_raw_prop(
        env,
        &mut obj,
        "inMeta",
        slab_to_u32_array_raw(env, in_meta)?,
    )?;
    set_raw_prop(env, &mut obj, "inData", slab_to_buffer_raw(env, in_data)?)?;
    set_raw_prop(
        env,
        &mut obj,
        "outMeta",
        slab_to_u32_array_raw(env, out_meta)?,
    )?;
    set_raw_prop(env, &mut obj, "outData", slab_to_buffer_raw(env, out_data)?)?;
    obj.set_named_property("inSlotU32s", nifra_http2::abi::IN_SLOT_U32S as u32)?;
    obj.set_named_property("outSlotU32s", nifra_http2::abi::OUT_SLOT_U32S as u32)?;
    Ok(obj)
}
