//! Runs the real `pricing` binary the way the api does.

use std::io::Write;
use std::process::{Command, Output, Stdio};

use serde_json::{json, Value};

fn pricing(args: &[&str], stdin: &str) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_pricing"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("pricing starts");
    child.stdin.take().unwrap().write_all(stdin.as_bytes()).unwrap();
    child.wait_with_output().unwrap()
}

fn stdout_json(output: &Output) -> Value {
    let stdout = std::str::from_utf8(&output.stdout).unwrap();
    assert_eq!(stdout.lines().count(), 1, "one line of JSON on stdout: {stdout:?}");
    serde_json::from_str(stdout).unwrap()
}

fn request() -> Value {
    json!({
        "region": "US-CA",
        "currency": "USD",
        "date": "2026-12-14",
        "items": [{ "sku": "bk-011", "category": "fiction", "unitPriceCents": 1999, "qty": 2 }],
        "coupons": ["SAVE10", "OLD5"],
        "shippingCents": 599
    })
}

#[test]
fn quote_prints_the_quote_and_exits_0() {
    let output = pricing(&["quote"], &request().to_string());
    assert_eq!(output.status.code(), Some(0));
    assert!(output.stderr.is_empty());
    let quote = stdout_json(&output);
    assert_eq!(quote["totalCents"], 4458);
    assert_eq!(quote["lines"][0]["taxCents"], 261);
    assert_eq!(quote["appliedCoupons"], json!(["SAVE10"]));
    assert_eq!(
        quote["rejectedCoupons"],
        json!([{ "code": "OLD5", "reason": "expired" }])
    );
}

#[test]
fn invalid_request_exits_2_with_the_error() {
    let mut request = request();
    request["items"][0]["qty"] = json!(0);
    let output = pricing(&["quote"], &request.to_string());
    assert_eq!(output.status.code(), Some(2));
    assert_eq!(
        stdout_json(&output),
        json!({ "error": "items[0].qty: must be between 1 and 99, got 0" })
    );
}

#[test]
fn malformed_json_exits_2_with_an_error() {
    for body in ["", "{\"region\": \"US-CA\",", "not json", "{\"region\": \"US-CA\"}"] {
        let output = pricing(&["quote"], body);
        assert_eq!(output.status.code(), Some(2), "{body:?}");
        let error = stdout_json(&output)["error"].as_str().unwrap().to_string();
        assert!(error.starts_with("malformed request: "), "{body:?}: {error}");
    }
}

#[test]
fn wrong_invocation_is_a_usage_error() {
    for args in [&[][..], &["price"], &["quote", "extra"]] {
        let output = pricing(args, "");
        assert_eq!(output.status.code(), Some(64), "{args:?}");
        assert!(output.stdout.is_empty(), "{args:?}");
        assert!(
            String::from_utf8_lossy(&output.stderr).starts_with("usage: pricing quote"),
            "{args:?}"
        );
    }
    let help = pricing(&["--help"], "");
    assert_eq!(help.status.code(), Some(0));
    assert!(String::from_utf8_lossy(&help.stdout).starts_with("usage: pricing quote"));
}
