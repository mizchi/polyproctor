// The bookshop's history for probes/realworld-replay.ts: commits as edits of fixtures/realworld, each
// on top of those before it.

export interface Edit {
  /** relative to fixtures/realworld */
  file: string;
  /** replace the one occurrence of from with to */
  from?: string;
  to?: string;
  /** or the file's whole text (a new file) */
  write?: string;
  /** or remove it */
  remove?: boolean;
}
export interface Commit {
  id: string;
  kind: 'feature' | 'break' | 'fix' | 'refactor' | 'docs' | 'test' | 'data' | 'contract' | 'style';
  message: string;
  /** what it should break, for the reader */
  expect?: string;
  edits: Edit[];
}

// a commit that breaks something is followed by the one that fixes it (a revert, as the edit undone)
const undo = (c: Commit, message: string): Commit => ({ id: `${c.id}-fix`, kind: 'fix', message, edits: c.edits.map((e) => ({ file: e.file, from: e.to, to: e.from })) });

const taxCa: Commit = {
  id: 'c03',
  kind: 'break',
  message: 'pricing: California at 7.5%',
  expect: 'the tax table test, the US-CA golden quotes, the e2e cart totals in US-CA',
  edits: [{ file: 'pricing/src/tax.rs', from: '(Region::UsCa, _) => 7250,', to: '(Region::UsCa, _) => 7500,' }],
};
const priceDesc: Commit = {
  id: 'c07',
  kind: 'break',
  message: 'api: price-desc sorts the wrong way',
  expect: "the API's sort test (e2e sorts price-asc only)",
  edits: [{ file: 'api/src/catalog.ts', from: "'price-desc': (a, b) => b.priceCents - a.priceCents,", to: "'price-desc': (a, b) => a.priceCents - b.priceCents," }],
};
const pageSize: Commit = {
  id: 'c11',
  kind: 'break',
  message: 'web: 15 books a page',
  expect: 'the e2e catalog tests that count a page (the API keeps 12 by default)',
  edits: [{ file: 'web/constants.js', from: 'export const PAGE_SIZE = 12;', to: 'export const PAGE_SIZE = 15;' }],
};
const title: Commit = {
  id: 'c13',
  kind: 'data',
  message: 'contracts: a title corrected in the catalog',
  expect: "the analytics contract test (the sample orders' titles), the e2e search",
  edits: [{ file: 'contracts/catalog.json', from: '"title": "The River Promise",', to: '"title": "The River Promises",' }],
};
const fx: Commit = {
  id: 'c15',
  kind: 'break',
  message: 'analytics: the euro at 0.93',
  expect: 'the analytics goldens in USD (the FR orders converted)',
  edits: [{ file: 'analytics/src/bookshop_analytics/fx.py', from: '"EUR": Decimal("0.92")', to: '"EUR": Decimal("0.93")' }],
};
const camel: Commit = {
  id: 'c19',
  kind: 'contract',
  message: 'pricing: appliedCoupons renamed couponsApplied',
  expect: 'the pricing goldens and CLI tests, the e2e coupon test (the API reads appliedCoupons); not the API tests (a fake pricing binary)',
  edits: [{ file: 'pricing/src/quote.rs', from: '    pub applied_coupons: Vec<Coupon>,', to: '    #[serde(rename = "couponsApplied")]\n    pub applied_coupons: Vec<Coupon>,' }],
};
const shippingBase: Commit = {
  id: 'c21',
  kind: 'break',
  message: 'shipping: US West standard base at 4.49',
  expect: "the rate card's tests, the e2e cart totals with standard shipping",
  edits: [{ file: 'shipping/internal/rates/rates.go', from: 'Standard: {"PostNet", 4, map[string]tariff{"USD": {399, 100, 250}}},', to: 'Standard: {"PostNet", 4, map[string]tariff{"USD": {449, 100, 250}}},' }],
};

export const HISTORY: Commit[] = [
  {
    id: 'c01',
    kind: 'docs',
    message: 'contracts: README wording',
    edits: [{ file: 'contracts/README.md', from: 'Each component tests its side of them.', to: 'Each component tests its own side of them.' }],
  },
  {
    id: 'c02',
    kind: 'docs',
    message: 'pricing: a doc comment on the bulk threshold',
    edits: [{ file: 'pricing/src/discount.rs', from: '/// Lines with at least this many units get the bulk discount.', to: '/// Lines with at least this many units (copies of one book) get the bulk discount.' }],
  },
  taxCa,
  undo(taxCa, 'pricing: California back at 7.25%'),
  {
    id: 'c05',
    kind: 'feature',
    message: "shipping: Christmas Eve 2026 off in the US",
    expect: 'the calendar tests that count US holidays and business days, the estimate over the holidays',
    edits: [{ file: 'shipping/internal/calendar/holidays.go', from: '\t{2026, 11, 26, "Thanksgiving Day"},\n\t{2026, 12, 25, "Christmas Day"},', to: '\t{2026, 11, 26, "Thanksgiving Day"},\n\t{2026, 12, 24, "Christmas Eve"},\n\t{2026, 12, 25, "Christmas Day"},' }],
  },
  {
    id: 'c05-tests',
    kind: 'test',
    message: 'shipping: the calendar and estimate tests know Christmas Eve',
    expect: 'the five tests c05 broke, by their own blocks of the test files; nothing else',
    edits: [
      { file: 'shipping/internal/calendar/calendar_test.go', from: '\tfor _, d := range []time.Time{date(2026, 12, 24), date(2026, 12, 28), date(2026, 6, 22)} {', to: '\tfor _, d := range []time.Time{date(2026, 12, 28), date(2026, 6, 22)} {' },
      { file: 'shipping/internal/calendar/calendar_test.go', from: '\t\t{"over Christmas", "US", date(2026, 12, 23), 2, date(2026, 12, 28)},', to: '\t\t{"over Christmas", "US", date(2026, 12, 23), 2, date(2026, 12, 29)},' },
      { file: 'shipping/internal/calendar/calendar_test.go', from: '\t\t"US": {usHolidays, [3]int{11, 11, 11}},', to: '\t\t"US": {usHolidays, [3]int{11, 12, 11}},' },
      { file: 'shipping/internal/calendar/calendar_test.go', from: '\t\t"US": {250, 250, 249},', to: '\t\t"US": {250, 249, 249},' },
      {
        file: 'shipping/internal/estimate/estimate_test.go',
        from: '\t\t{"US-CA", "USD", 699, date(2026, 12, 28), 1699, date(2026, 12, 22)},\n\t\t{"US-TX", "USD", 774, date(2026, 12, 29), 1949, date(2026, 12, 23)},\n\t\t{"US-NY", "USD", 849, date(2026, 12, 30), 2199, date(2026, 12, 23)},',
        to: '\t\t{"US-CA", "USD", 699, date(2026, 12, 29), 1699, date(2026, 12, 22)},\n\t\t{"US-TX", "USD", 774, date(2026, 12, 30), 1949, date(2026, 12, 23)},\n\t\t{"US-NY", "USD", 849, date(2026, 12, 31), 2199, date(2026, 12, 23)},',
      },
    ],
  },
  {
    id: 'c06',
    kind: 'refactor',
    message: 'shipping: packing names its box index',
    edits: [
      {
        file: 'shipping/internal/packing/packing.go',
        from: '\t\ti := slices.IndexFunc(boxes, func(b Box) bool { return b.ContentGrams+it.WeightGrams <= p.CapacityGrams })\n\t\tif i < 0 {\n\t\t\tboxes = append(boxes, Box{})\n\t\t\ti = len(boxes) - 1\n\t\t}\n\t\tboxes[i].Items = append(boxes[i].Items, it)\n\t\tboxes[i].ContentGrams += it.WeightGrams',
        to: '\t\tbox := slices.IndexFunc(boxes, func(b Box) bool { return b.ContentGrams+it.WeightGrams <= p.CapacityGrams })\n\t\tif box < 0 {\n\t\t\tboxes = append(boxes, Box{})\n\t\t\tbox = len(boxes) - 1\n\t\t}\n\t\tboxes[box].Items = append(boxes[box].Items, it)\n\t\tboxes[box].ContentGrams += it.WeightGrams',
      },
    ],
  },
  priceDesc,
  undo(priceDesc, 'api: price-desc sorts high to low again'),
  {
    id: 'c09',
    kind: 'test',
    message: 'api: a test for a search that matches nothing',
    edits: [
      {
        file: 'api/tests/catalog.test.ts',
        from: "  it('matches title and author case-insensitively, every term', () => {",
        to: "  it('finds nothing for a term no book has', () => {\n    const result = testCatalog().search({ ...defaults, query: 'zeppelin' });\n    assert.deepEqual([result.total, result.totalPages, result.items], [0, 0, []]);\n  });\n\n  it('matches title and author case-insensitively, every term', () => {",
      },
    ],
  },
  {
    id: 'c10',
    kind: 'style',
    message: 'web: a darker ink',
    edits: [{ file: 'web/styles.css', from: '  --ink: #1d232a;', to: '  --ink: #11161b;' }],
  },
  pageSize,
  undo(pageSize, 'web: 12 books a page again'),
  title,
  undo(title, 'contracts: the title as the orders have it'),
  fx,
  undo(fx, 'analytics: the euro back at 0.92'),
  {
    id: 'c17',
    kind: 'feature',
    message: 'analytics: anomalies by a fixed floor, with its test',
    edits: [
      {
        file: 'analytics/src/bookshop_analytics/anomalies.py',
        from: 'def iqr_anomalies(series: Sequence[tuple[date, int]], *, k: float = 1.5) -> list[Anomaly]:',
        to: 'def below_floor(series: Sequence[tuple[date, int]], floor: int) -> list[date]:\n    """The days whose value is under ``floor``, in order."""\n    return [day for day, value in series if value < floor]\n\n\ndef iqr_anomalies(series: Sequence[tuple[date, int]], *, k: float = 1.5) -> list[Anomaly]:',
      },
      {
        file: 'analytics/tests/test_anomalies.py',
        from: 'from bookshop_analytics.anomalies import Method, iqr_anomalies, zscore_anomalies',
        to: 'from bookshop_analytics.anomalies import Method, below_floor, iqr_anomalies, zscore_anomalies',
      },
      {
        file: 'analytics/tests/test_anomalies.py',
        from: 'def test_trailing_window_finds_a_spike_the_trend_hides():',
        to: 'def test_below_floor_lists_the_quiet_days():\n    series = _series([5, 0, 7, 1])\n    assert below_floor(series, 2) == [START + timedelta(days=1), START + timedelta(days=3)]\n\n\ndef test_trailing_window_finds_a_spike_the_trend_hides():',
      },
    ],
  },
  {
    id: 'c18',
    kind: 'refactor',
    message: 'pricing: subtract takes the discount by value',
    edits: [{ file: 'pricing/src/discount.rs', from: '        *amount -= discount;', to: '        *amount -= *discount;' }],
  },
  camel,
  undo(camel, 'pricing: appliedCoupons as the contract has it'),
  shippingBase,
  undo(shippingBase, 'shipping: US West standard base back at 3.99'),
  {
    id: 'c23',
    kind: 'docs',
    message: 'pricing: README on the exit codes',
    edits: [{ file: 'pricing/README.md', from: 'prints the quote on stdout.', to: 'prints the quote on stdout (one line of JSON).' }],
  },
  {
    id: 'c24',
    kind: 'test',
    message: 'e2e: the first page has a next page',
    edits: [{ file: 'e2e/catalog.spec.ts', from: "  await expect(view.getByTestId('page-prev')).toBeDisabled();", to: "  await expect(view.getByTestId('page-prev')).toBeDisabled();\n  await expect(view.getByTestId('page-next')).toBeEnabled();" }],
  },
  {
    id: 'c25',
    kind: 'refactor',
    message: 'api: the search terms by a named helper',
    edits: [
      {
        file: 'api/src/catalog.ts',
        from: "    const terms = params.query.toLowerCase().split(/\\s+/).filter(Boolean);",
        to: '    const terms = termsOf(params.query);',
      },
      {
        file: 'api/src/catalog.ts',
        from: 'export class Catalog {',
        to: "/** The words of a search, lower-cased. */\nconst termsOf = (query: string) => query.toLowerCase().split(/\\s+/).filter(Boolean);\n\nexport class Catalog {",
      },
    ],
  },
];
