//! `pricing quote`: reads a quote request (JSON) on stdin and prints the
//! quote on stdout.
//!
//! Exit status: 0 with the quote; 2 with `{"error": "..."}` on stdout when
//! the request cannot be priced; 64 for a wrong invocation (usage on stderr);
//! 1 when stdin or stdout fail.

use std::io::{self, Read, Write};
use std::process::ExitCode;

use serde_json::json;

const USAGE: &str = "usage: pricing quote < request.json\n\n\
Prints the quote for the request on stdin (contracts/README.md).\n";

/// The request cannot be priced.
const EXIT_INVALID_REQUEST: u8 = 2;
/// `EX_USAGE` of sysexits.h.
const EXIT_USAGE: u8 = 64;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.iter().map(String::as_str).collect::<Vec<_>>().as_slice() {
        ["quote"] => quote(),
        ["help" | "-h" | "--help"] => {
            print!("{USAGE}");
            ExitCode::SUCCESS
        }
        _ => {
            eprint!("{USAGE}");
            ExitCode::from(EXIT_USAGE)
        }
    }
}

fn quote() -> ExitCode {
    let mut body = Vec::new();
    if let Err(err) = io::stdin().read_to_end(&mut body) {
        eprintln!("pricing: reading stdin: {err}");
        return ExitCode::FAILURE;
    }
    let (output, status) = match pricing::quote_json(&body) {
        Ok(quote) => (
            serde_json::to_string(&quote).expect("a quote serializes"),
            ExitCode::SUCCESS,
        ),
        Err(err) => (
            json!({ "error": err.to_string() }).to_string(),
            ExitCode::from(EXIT_INVALID_REQUEST),
        ),
    };
    let mut stdout = io::stdout().lock();
    if let Err(err) = writeln!(stdout, "{output}").and_then(|()| stdout.flush()) {
        eprintln!("pricing: writing stdout: {err}");
        return ExitCode::FAILURE;
    }
    status
}
