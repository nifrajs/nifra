//! `head_bench <fork|upstream> <get|post|browser> <count>`: parse one head `count` times and print
//! nanoseconds per parse. Under callgrind, instructions divided by `count` give the cost.

#[path = "support/heads.rs"]
mod heads;

use std::hint::black_box;
use std::mem::MaybeUninit;

macro_rules! run {
    ($parser:ident, $head:expr, $count:expr) => {
        for _ in 0..$count {
            let mut headers = [const { MaybeUninit::uninit() }; 64];
            let mut request = $parser::Request::new(&mut []);
            let parsed = request.parse_with_uninit_headers(black_box($head), &mut headers);
            black_box((&parsed, request.path, request.headers.len()));
        }
    };
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let args: Vec<String> = std::env::args().collect();
    let [_, parser, case, count] = args.as_slice() else {
        return Err("usage: head_bench <fork|upstream> <case> <count>".into());
    };
    let head = heads::ALL
        .iter()
        .find(|(name, _)| name == case)
        .ok_or("unknown case")?
        .1;
    let count: u32 = count.parse()?;
    let start = std::time::Instant::now();
    match parser.as_str() {
        "fork" => run!(httparse, head, count),
        "upstream" => run!(upstream, head, count),
        _ => return Err("unknown parser".into()),
    }
    println!(
        "{:.2}",
        start.elapsed().as_nanos() as f64 / f64::from(count)
    );
    Ok(())
}
