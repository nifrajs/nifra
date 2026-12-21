//! Modular HTTP/1.1 parser, chunked decoder, smuggling guards, and response serializer.

pub mod chunked;
pub mod fast_routes;
pub mod parse;
pub mod smuggling;
pub mod stream_frame;
pub mod template;

pub use chunked::{ChunkResume, StreamChunkDecoder, StreamChunkStep};
pub use fast_routes::FastRouteTable;
pub use parse::{
    collect_headers_block, find_header_value, has_browser_origin, is_h2_preface_prefix,
    parse_http1_resume, ParseError, ParseLimits, ParseStatus, ParsedRequest, StreamBodyKind,
};
pub use smuggling::{is_valid_host, method_to_idx, trim_ows};
pub use stream_frame::{
    write_chunk, write_final_chunk, write_informational_frame, write_stream_head,
    write_stream_head_versioned,
};
pub use template::{reason_phrase, write_block_response_at, PreparedTemplates};
