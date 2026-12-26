use http_body_util::{combinators::BoxBody, BodyExt, Empty, Full};
use hyper::{body::Bytes, http::Method, server, service::service_fn, Request, Response};
use hyper_util::rt::TokioIo;
use std::net::SocketAddr;
use tokio::net::TcpListener;

static PATH_PREFIX: &'static str = "/user/";

#[tokio::main]
async fn main() -> Result<(), std::io::Error> {
    let addr: SocketAddr = "0.0.0.0:3000".parse().unwrap();
    let listener = TcpListener::bind(addr).await?;

    loop {
        let (stream, _) = listener.accept().await?;
        let io = TokioIo::new(stream);
        tokio::task::spawn(async move {
            let _ = server::conn::http1::Builder::new()
                .pipeline_flush(true)
                .serve_connection(io, service_fn(handle))
                .await;
        });
    }
}

async fn handle(
    req: Request<hyper::body::Incoming>,
) -> Result<Response<BoxBody<hyper::body::Bytes, hyper::Error>>, hyper::Error> {
    if req.method() == Method::GET && req.uri().path() == "/serialization" {
        return Ok(serialization(req.uri().query()));
    }
    if req.method() == Method::POST && req.uri().path() == "/deserialization" {
        return deserialization(req).await;
    }
    match (req.method(), req.uri().path()) {
        (&Method::GET, "/") | (&Method::POST, "/user") => return Ok(Response::new(empty())),
        (&Method::GET, x) => {
            if let Some((_, x)) = x.split_once(PATH_PREFIX) {
                return Ok(Response::new(full(x.to_owned())));
            }
        }
        _ => {}
    }
    return Ok(Response::builder().status(404).body(empty()).unwrap());
}

#[inline]
fn full<T: Into<Bytes>>(chunk: T) -> BoxBody<Bytes, hyper::Error> {
    Full::new(chunk.into())
        .map_err(|never| match never {})
        .boxed()
}

#[inline]
fn empty() -> BoxBody<Bytes, hyper::Error> {
    Empty::<Bytes>::new()
        .map_err(|never| match never {})
        .boxed()
}

type Reply = Response<BoxBody<Bytes, hyper::Error>>;

// The two handlers below follow the rules of the benchmark's nifra entry (app.mjs).
fn status(code: u16) -> Reply {
    Response::builder()
        .status(code)
        .header("content-type", "text/plain; charset=utf-8")
        .body(empty())
        .unwrap()
}

fn json(text: String) -> Reply {
    Response::builder()
        .header("content-type", "application/json")
        .body(full(text))
        .unwrap()
}

fn serialization(query: Option<&str>) -> Reply {
    let mut pairs = query.unwrap_or("").split('&').filter(|p| !p.is_empty());
    let seed = match (pairs.next().and_then(|p| p.strip_prefix("seed=")), pairs.next()) {
        (Some(s), None) if s.len() == 8 && s.bytes().all(|b| b.is_ascii_lowercase()) => s,
        _ => return status(400),
    };
    let item = format!("{{\"seed\":\"{seed}\"}}");
    json(format!("[{}]", vec![item; 100].join(",")))
}

fn is_json(header: &str) -> bool {
    let kind = header.split(';').next().unwrap_or("").trim().to_ascii_lowercase();
    kind == "text/x-json"
        || kind.strip_prefix("application/").is_some_and(|sub| {
            matches!(sub, "json" | "jsonrequest")
                || (sub.ends_with("+json") && sub.len() > 5 && !sub.contains('/'))
        })
}

async fn deserialization(req: Request<hyper::body::Incoming>) -> Result<Reply, hyper::Error> {
    let kind = req.headers().get("content-type").and_then(|v| v.to_str().ok());
    if !is_json(kind.unwrap_or("")) {
        return Ok(status(415));
    }
    if req.uri().query().is_some() {
        return Ok(status(400));
    }
    let body = req.into_body().collect().await?.to_bytes();
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(&body) else {
        return Ok(status(400));
    };
    let Some(items) = value.get("items").and_then(|v| v.as_array()).filter(|a| a.len() == 100) else {
        return Ok(status(400));
    };
    let mut checksum = 0u64;
    for item in items {
        match item.get("id").and_then(|v| v.as_u64()) {
            Some(id) if id <= 1_000_000 => checksum += id,
            _ => return Ok(status(400)),
        }
    }
    Ok(json(format!("{{\"count\":100,\"checksum\":{checksum}}}")))
}
