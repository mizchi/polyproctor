// A node:test reporter that writes TAP 14 with `location` on every test point, so that a stream
// of several files says which file each passing test is in (node's own TAP reporter gives the
// location of failures and suites only). Plain JavaScript, so that any Node with the test
// runner can load it:
//
//   node --test --test-reporter=<this file> test/*.test.mjs
//
// The format is the one src/results.ts reads (`tap`).

const yamlString = (s) => (/^[\w .,:/@()-]*$/.test(s) && !/^\s|\s$|: /.test(s) ? s : JSON.stringify(s));
const escape = (s) => String(s).replace(/\\/g, '\\\\').replace(/#/g, '\\#').replace(/\n/g, ' ');

export default async function* tap(source) {
  yield 'TAP version 14\n';
  for await (const { type, data } of source) {
    const indent = '    '.repeat(data?.nesting ?? 0);
    if (type === 'test:start') yield `${indent}# Subtest: ${data.name}\n`;
    else if (type === 'test:pass' || type === 'test:fail') {
      const d = data.details ?? {};
      const ok = type === 'test:pass';
      const directive = data.skip !== undefined ? ` # SKIP${typeof data.skip === 'string' ? ` ${escape(data.skip)}` : ''}` : data.todo !== undefined ? ` # TODO${typeof data.todo === 'string' ? ` ${escape(data.todo)}` : ''}` : '';
      const y = [`duration_ms: ${d.duration_ms ?? 0}`, `type: '${d.type ?? 'test'}'`];
      if (data.file) y.push(`location: ${yamlString(`${data.file}:${data.line ?? 1}:${data.column ?? 1}`)}`);
      if (!ok && d.error) {
        const err = d.error.cause ?? d.error;
        if (d.error.failureType) y.push(`failureType: '${d.error.failureType}'`);
        y.push(`error: ${yamlString(String(err.message ?? err).split('\n')[0])}`);
        if (err.stack) y.push('stack: |-', ...String(err.stack).split('\n').map((l) => `  ${l}`));
      }
      yield `${indent}${ok ? 'ok' : 'not ok'} ${data.testNumber} - ${escape(data.name)}${directive}\n${indent}  ---\n${y.map((l) => `${indent}  ${l}\n`).join('')}${indent}  ...\n`;
    } else if (type === 'test:plan') yield `${indent}1..${data.count}\n`;
    else if (type === 'test:diagnostic' && !data.nesting) yield `# ${String(data.message).replace(/\n/g, '\n# ')}\n`;
  }
}
