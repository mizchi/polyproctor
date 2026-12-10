// A test runner in no particular language: TAP for each unit it is given, one at a time, with a
// pause between, so that a reader can tell the stream from the end. FAIL in a unit's name fails it.
const units = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
console.log('TAP version 14');
for (const [i, u] of units.entries()) {
  if (i) await sleep(300);
  console.log(`# Subtest: ${u}`);
  console.log(`    ok 1 - ${u} works`);
  console.log(`      ---\n      duration_ms: 12\n      ...`);
  console.log(`    ${u.includes('FAIL') ? 'not ok' : 'ok'} 2 - ${u} edge`);
  console.log(`    1..2`);
  console.log(`${u.includes('FAIL') ? 'not ok' : 'ok'} ${i + 1} - ${u}`);
  console.log(`  ---\n  location: '${u}:1:1'\n  ...`);
}
console.log(`1..${units.length}`);
process.exitCode = units.some((u) => u.includes('FAIL')) ? 1 : 0;
