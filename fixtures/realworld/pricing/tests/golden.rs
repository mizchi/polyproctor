//! The golden quotes of `contracts/quotes/`: `{ "request": ..., "quote": ... }`.
//! The api's pricing client tests read the same files.

use std::fs;
use std::path::PathBuf;

use serde_json::Value;

fn quotes_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../contracts/quotes")
}

fn check(name: &str) {
    let path = quotes_dir().join(format!("{name}.json"));
    let text = fs::read_to_string(&path).unwrap_or_else(|err| panic!("reading {}: {err}", path.display()));
    let case: Value = serde_json::from_str(&text).unwrap_or_else(|err| panic!("parsing {}: {err}", path.display()));
    let request = case["request"].to_string();
    let quote = pricing::quote_json(request.as_bytes()).unwrap_or_else(|err| panic!("{name}: {err}"));
    let actual = serde_json::to_value(quote).unwrap();
    assert_eq!(
        actual,
        case["quote"],
        "{name}: actual quote\n{}",
        serde_json::to_string_pretty(&actual).unwrap()
    );
}

macro_rules! golden {
    ($($test:ident => $name:literal,)*) => {
        $(
            #[test]
            fn $test() {
                check($name);
            }
        )*

        const CASES: &[&str] = &[$($name),*];
    };
}

golden! {
    us_ca_save10 => "us-ca-save10",
    us_ny_no_coupons_defaults => "us-ny-no-coupons-defaults",
    bulk_ties_us_or_winter25_before_window => "bulk-ties-us-or-winter25-before-window",
    fiction2_us_tx_textbook_exempt => "fiction2-us-tx-textbook-exempt",
    rejected_not_eligible_and_unknown => "rejected-not-eligible-and-unknown",
    winter25_de_bulk_children => "winter25-de-bulk-children",
    expired_winter25_fr_save10 => "expired-winter25-fr-save10",
    old5_first_save10_not_combinable => "old5-first-save10-not-combinable",
    expired_old5_duplicate_save10 => "expired-old5-duplicate-save10",
    fiveoff_save10_allocation_remainders => "fiveoff-save10-allocation-remainders",
    fiveoff_below_minimum_free_item => "fiveoff-below-minimum-free-item",
    jp_yen_save10_tie_fiveoff_not_eligible => "jp-yen-save10-tie-fiveoff-not-eligible",
    gb_comics_tax_fiction2_half_even => "gb-comics-tax-fiction2-half-even",
    us_tx_tax_ties_half_even => "us-tx-tax-ties-half-even",
    all_coupons_us_ca_winter25_last_day => "all-coupons-us-ca-winter25-last-day",
}

/// A golden file without a test here would be checked by nobody.
#[test]
fn every_golden_file_has_a_test() {
    let mut files: Vec<String> = fs::read_dir(quotes_dir())
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .filter_map(|file| file.strip_suffix(".json").map(str::to_string))
        .collect();
    files.sort();
    let mut cases: Vec<String> = CASES.iter().map(|case| case.to_string()).collect();
    cases.sort();
    assert_eq!(files, cases);
}
