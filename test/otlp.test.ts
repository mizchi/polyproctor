import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { exportOtlp } from '../src/otlp.ts';

interface Got { url: string; headers: IncomingHttpHeaders; body: Buffer }

/** a receiver that answers each request with the next of answers (status, headers, body), the last again */
async function receiver(answers: [number, Record<string, string>?, string?][]) {
  const got: Got[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      got.push({ url: req.url!, headers: req.headers, body: Buffer.concat(chunks) });
      const [status, headers, body] = answers[Math.min(got.length - 1, answers.length - 1)];
      res.writeHead(status, headers);
      res.end(body ?? '{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { got, base, close: () => new Promise((r) => server.close(r)) };
}

const body = JSON.stringify({ resourceSpans: [{ scopeSpans: [{ spans: [{ name: 'run' }] }] }] });

test('exportOtlp: POSTs the traces as JSON to the endpoint the OTEL_EXPORTER_OTLP_* variables give, with their headers', async () => {
  const r = await receiver([[200]]);
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `${r.base}/otlp`, OTEL_EXPORTER_OTLP_HEADERS: 'api-key=a%20b, x-team=ci', OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-team=tests' }), undefined);
    assert.equal(r.got.length, 1);
    assert.equal(r.got[0].url, '/otlp/v1/traces');
    assert.equal(r.got[0].headers['content-type'], 'application/json');
    assert.equal(r.got[0].headers['api-key'], 'a b');
    assert.equal(r.got[0].headers['x-team'], 'tests');
    assert.deepEqual(JSON.parse(r.got[0].body.toString()), JSON.parse(body));
    // the traces' endpoint as it is; gzip where the compression says so
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `${r.base}/no`, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${r.base}/t`, OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip' }), undefined);
    assert.equal(r.got[1].url, '/t');
    assert.equal(r.got[1].headers['content-encoding'], 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(r.got[1].body).toString()), JSON.parse(body));
    // nothing without an endpoint, when the SDK is disabled, or the traces' exporter is none
    for (const env of [{}, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_SDK_DISABLED: 'true' }, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_TRACES_EXPORTER: 'none' }]) assert.equal(await exportOtlp(body, env), undefined);
    assert.match((await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }))!, /grpc/);
    assert.equal(r.got.length, 2);
  } finally {
    await r.close();
  }
});

test('exportOtlp: retries what the spec retries, at the Retry-After it is given; says what was not taken', async () => {
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  const r = await receiver([[503, { 'retry-after': '2' }], [429], [200, {}, JSON.stringify({ partialSuccess: { rejectedSpans: '1', errorMessage: 'too old' } })]]);
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_EXPORTER_OTLP_TIMEOUT: '60000' }, wait), `OTLP sent to ${r.base}/v1/traces: 1 spans rejected: too old`);
    assert.equal(r.got.length, 3);
    assert.equal(waits[0], 2000);
    assert.ok(waits[1] >= 1200 && waits[1] <= 1800, String(waits[1]));
  } finally {
    await r.close();
  }
  // a 400 is not retried; a receiver that is not there is, within the timeout
  const bad = await receiver([[400, {}, 'bad']]);
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: bad.base }, wait), `OTLP not sent to ${bad.base}/v1/traces: HTTP 400: bad`);
    assert.equal(bad.got.length, 1);
  } finally {
    await bad.close();
  }
  waits.length = 0;
  const said = await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: bad.base, OTEL_EXPORTER_OTLP_TIMEOUT: '60000' }, wait);
  assert.match(said!, /^OTLP not sent to .*: .*ECONNREFUSED/);
  assert.equal(waits.length, 4);
});

const openssl = spawnSync('openssl', ['version']).status === 0;

test('exportOtlp: https with the CA, and the client certificate and key, the variables name', { skip: !openssl && 'no openssl' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'otlp-tls-'));
  const make = (name: string) =>
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, `${name}.key`), '-out', join(dir, `${name}.pem`), '-days', '1', '-subj', `/CN=${name}`, '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
  make('server');
  make('client');
  const got: string[] = [];
  const server = createHttpsServer({ key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, 'server.pem')), ca: readFileSync(join(dir, 'client.pem')), requestCert: true, rejectUnauthorized: true }, (req, res) => {
    got.push(`${req.url} ${(req.socket as TLSSocket).getPeerCertificate().subject?.CN}`);
    req.resume();
    req.on('end', () => res.end('{}'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const wait = async () => {};
  try {
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: url, OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'server.pem'), OTEL_EXPORTER_OTLP_CLIENT_CERTIFICATE: join(dir, 'client.pem'), OTEL_EXPORTER_OTLP_CLIENT_KEY: join(dir, 'client.key') };
    assert.equal(await exportOtlp(body, env, wait), undefined);
    assert.deepEqual(got, ['/v1/traces client']);
    // a CA that does not sign the server's certificate: not sent, and not retried
    assert.match((await exportOtlp(body, { ...env, OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'client.pem') }, wait))!, /^OTLP not sent to .*: .*(self[- ]signed|verify)/i);
    // without the client's certificate the server does not take it
    assert.match((await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: url, OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'server.pem') }, wait))!, /^OTLP not sent to /);
    assert.equal(got.length, 1);
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
