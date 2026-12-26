//! The forked `httparse` gives upstream's answer for every request head: status, error, method,
//! target, version and each field. The fork's changes are SIMD paths chosen by position and length,
//! so inputs vary both.

#[path = "../examples/support/heads.rs"]
mod heads;

macro_rules! outcome {
    ($parser:ident, $input:expr) => {{
        let mut headers = [$parser::EMPTY_HEADER; 8];
        let mut request = $parser::Request::new(&mut headers);
        let status = match request.parse($input) {
            Ok($parser::Status::Complete(n)) => Ok(Some(n)),
            Ok($parser::Status::Partial) => Ok(None),
            Err(error) => Err(format!("{error:?}")),
        };
        let fields: Vec<(String, Vec<u8>)> = request
            .headers
            .iter()
            .take_while(|h| !h.name.is_empty())
            .map(|h| (h.name.to_owned(), h.value.to_vec()))
            .collect();
        (
            status,
            request.method.map(str::to_owned),
            request.path.map(str::to_owned),
            request.version,
            fields,
        )
    }};
}

fn same(input: &[u8]) {
    // Its own allocation of exactly this length: under AddressSanitizer a load past the end fails,
    // where a sub-slice of a longer buffer would hide it.
    let exact: Box<[u8]> = input.into();
    assert_eq!(
        outcome!(httparse, &exact),
        outcome!(upstream, &exact),
        "input: {:?}",
        String::from_utf8_lossy(input)
    );
}

/// Heads whose target, name and value end at every offset around the 8, 16 and 32 byte blocks.
fn corpus() -> Vec<Vec<u8>> {
    let mut all: Vec<Vec<u8>> = heads::ALL.iter().map(|(_, head)| head.to_vec()).collect();
    for n in 0..70 {
        let run = "a".repeat(n);
        all.push(format!("GET /{run} HTTP/1.1\r\nHost: h\r\n\r\n").into_bytes());
        all.push(format!("GET / HTTP/1.1\r\nX{run}: v\r\nHost: h\r\n\r\n").into_bytes());
        all.push(format!("GET / HTTP/1.1\r\nHost: {run}\r\nA: b\r\n\r\n").into_bytes());
        all.push(format!("GET / HTTP/1.1\r\nX{run}_.!~: \tv{run} \t\r\n\r\n").into_bytes());
    }
    all
}

#[test]
fn every_byte_at_every_position() {
    for head in corpus() {
        for at in 0..head.len() {
            let mut changed = head.clone();
            for byte in 0..=u8::MAX {
                changed[at] = byte;
                same(&changed);
            }
        }
    }
}

#[test]
fn every_truncation_and_deletion() {
    for head in corpus() {
        for at in 0..head.len() {
            same(&head[..at]);
            same(&head[at..]);
            let mut shorter = head.clone();
            shorter.remove(at);
            same(&shorter);
        }
        same(&head);
    }
}

#[test]
fn random_edits() {
    let corpus = corpus();
    let mut state = 0x9e37_79b9_7f4a_7c15_u64;
    let mut next = move |bound: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % bound.max(1) as u64) as usize
    };
    const TOKENS: &[&[u8]] = &[
        b"\r\n",
        b"\n",
        b"\r",
        b":",
        b" ",
        b"\t",
        b"\0",
        b"\x7f",
        b"\x80",
        b"-",
        b"_",
        b"@",
        b"HTTP/1.1",
        b"GET ",
        b"aaaaaaaaaaaaaaaa",
    ];
    for _ in 0..400_000 {
        let mut head = corpus[next(corpus.len())].clone();
        for _ in 0..=next(4) {
            let at = next(head.len() + 1);
            let token = TOKENS[next(TOKENS.len())];
            let end = (at + next(3)).min(head.len());
            head.splice(at..end, token.iter().copied());
        }
        same(&head);
    }
}
