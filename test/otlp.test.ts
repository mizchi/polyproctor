import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import { createSecureServer as createSecureHttp2Server, createServer as createHttp2Server, type ServerHttp2Stream } from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import { connect as netConnect, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TLSSocket } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { exportOtlp, protobufFields, proxyFor, tracesToProtobuf } from '../src/otlp.ts';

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
const openssl = spawnSync('openssl', ['version']).status === 0;

test('exportOtlp: POSTs the traces as JSON (http/json) to the endpoint the OTEL_EXPORTER_OTLP_* variables give, with their headers', async () => {
  const r = await receiver([[200]]);
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `${r.base}/otlp`, OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_HEADERS: 'api-key=a%20b, x-team=ci', OTEL_EXPORTER_OTLP_TRACES_HEADERS: 'x-team=tests' }), undefined);
    assert.equal(r.got.length, 1);
    assert.equal(r.got[0].url, '/otlp/v1/traces');
    assert.equal(r.got[0].headers['content-type'], 'application/json');
    assert.equal(r.got[0].headers['api-key'], 'a b');
    assert.equal(r.got[0].headers['x-team'], 'tests');
    assert.deepEqual(JSON.parse(r.got[0].body.toString()), JSON.parse(body));
    // the traces' endpoint as it is; gzip where the compression says so
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `${r.base}/no`, OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `${r.base}/t`, OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'http/json', OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip' }), undefined);
    assert.equal(r.got[1].url, '/t');
    assert.equal(r.got[1].headers['content-encoding'], 'gzip');
    assert.deepEqual(JSON.parse(gunzipSync(r.got[1].body).toString()), JSON.parse(body));
    // nothing without an endpoint, when the SDK is disabled, or the traces' exporter is none
    for (const env of [{}, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_SDK_DISABLED: 'true' }, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_TRACES_EXPORTER: 'none' }]) assert.equal(await exportOtlp(body, env), undefined);
    assert.match((await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: r.base, OTEL_EXPORTER_OTLP_PROTOCOL: 'zipkin' }))!, /protocol zipkin is not/);
    assert.equal(r.got.length, 2);
  } finally {
    await r.close();
  }
});

/** the names of the spans of an ExportTraceServiceRequest (protobuf), with the fields they are under */
function spanNames(b: Uint8Array): string[] {
  const at = (x: Uint8Array, n: number) => protobufFields(x).filter(([k, w]) => k === n && w === 2).map(([, , v]) => v as Uint8Array);
  return at(b, 1).flatMap((rs) => at(rs, 2).flatMap((ss) => at(ss, 2).map((sp) => Buffer.from(at(sp, 5)[0] ?? []).toString())));
}

test('exportOtlp: binary protobuf by default (http/protobuf), its answer read as protobuf', async () => {
  const traces = { resourceSpans: [{ resource: { attributes: [{ key: 'service.name', value: { stringValue: 'polyproctor' } }] }, scopeSpans: [{ scope: { name: 'proctor' }, spans: [
    { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331', name: 'run', kind: 1, startTimeUnixNano: '1797498929541000000', endTimeUnixNano: '1797498929641000000', attributes: [{ key: 'sched.cores', value: { intValue: '4' } }], status: { code: 1 } },
    { traceId: '0af7651916cd43dd8448eb211c80319c', spanId: '00f067aa0ba902b7', parentSpanId: 'b7ad6b7169203331', name: 'batch a', links: [{ traceId: '0af7651916cd43dd8448eb211c80319c', spanId: 'b7ad6b7169203331' }] },
  ] }] }] };
  const pb = tracesToProtobuf(traces);
  assert.deepEqual(spanNames(pb), ['run', 'batch a']);
  // the first span's fields: ids as bytes, the times as fixed64
  const span = protobufFields(protobufFields(protobufFields(protobufFields(pb)[0][2] as Uint8Array)[1][2] as Uint8Array)[1][2] as Uint8Array);
  assert.equal(Buffer.from(span.find(([n]) => n === 1)![2] as Uint8Array).toString('hex'), '0af7651916cd43dd8448eb211c80319c');
  assert.equal((span.find(([n]) => n === 7)![2] as Buffer).readBigUInt64LE(), 1797498929541000000n);
  // an answer of partial success, in protobuf
  const answer = Buffer.from([0x0a, 0x07, 0x08, 0x02, 0x12, 0x03, ...Buffer.from('old')]);
  const r = await receiver([[200, { 'content-type': 'application/x-protobuf' }, answer.toString('latin1')]]);
  try {
    assert.equal(await exportOtlp(JSON.stringify(traces), { OTEL_EXPORTER_OTLP_ENDPOINT: r.base }), `OTLP sent to ${r.base}/v1/traces: 2 spans rejected: old`);
    assert.equal(r.got[0].headers['content-type'], 'application/x-protobuf');
    assert.deepEqual(spanNames(r.got[0].body), ['run', 'batch a']);
  } finally {
    await r.close();
  }
});

test('exportOtlp: grpc (TraceService/Export over HTTP/2): the message framed, its status in the trailers, retried as the spec says', async () => {
  const got: { path: string; headers: IncomingHttpHeaders; body: Buffer }[] = [];
  const answers: [number, string?, Buffer?][] = [[14, 'try later'], [0, undefined, Buffer.from([0x0a, 0x02, 0x08, 0x01])], [3, 'bad'], [0]];
  const server = createHttp2Server();
  server.on('stream', (stream: ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      got.push({ path: String(headers[':path']), headers: headers as IncomingHttpHeaders, body: Buffer.concat(chunks) });
      const [status, message, reply] = answers[Math.min(got.length - 1, answers.length - 1)];
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status), ...(message ? { 'grpc-message': encodeURIComponent(message) } : {}) }));
      const m = reply ?? Buffer.alloc(0);
      const prefix = Buffer.alloc(5);
      prefix.writeUInt32BE(m.length, 1);
      stream.end(Buffer.concat([prefix, m]));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const waits: number[] = [];
  const wait = async (ms: number) => void waits.push(ms);
  try {
    // UNAVAILABLE, then a partial success: the endpoint without a scheme, insecure
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_INSECURE: 'true', OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc', OTEL_EXPORTER_OTLP_HEADERS: 'x-team=ci' }, wait), `OTLP sent to http://127.0.0.1:${port}: 1 spans rejected`);
    assert.equal(got.length, 2);
    assert.equal(waits.length, 1);
    assert.equal(got[0].path, '/opentelemetry.proto.collector.trace.v1.TraceService/Export');
    assert.equal(got[0].headers['content-type'], 'application/grpc');
    assert.equal(got[0].headers['x-team'], 'ci');
    // the length-prefixed message: not compressed, its length, then the request
    assert.equal(got[0].body[0], 0);
    assert.equal(got[0].body.readUInt32BE(1), got[0].body.length - 5);
    assert.deepEqual(spanNames(got[0].body.subarray(5)), ['run']);
    // INVALID_ARGUMENT is not retried
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_TRACES_PROTOCOL: 'grpc' }, wait), `OTLP not sent to http://127.0.0.1:${port}: grpc status 3: bad`);
    assert.equal(got.length, 3);
    // gzip: the message compressed, as grpc-encoding says
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc', OTEL_EXPORTER_OTLP_COMPRESSION: 'gzip' }, wait), undefined);
    assert.equal(got[3].headers['grpc-encoding'], 'gzip');
    assert.equal(got[3].body[0], 1);
    assert.deepEqual(spanNames(gunzipSync(got[3].body.subarray(5))), ['run']);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('exportOtlp: through the proxy HTTP_PROXY or HTTPS_PROXY names, unless NO_PROXY names the host; never for loopback', async () => {
  for (const [host, noProxy, proxied] of [
    ['otlp.example.com', '', true], ['otlp.example.com', 'example.com', false], ['otlp.example.com', '.example.com', false], ['otlp.example.com', '*', false],
    ['otlp.example.com', 'other.com, example.com:4318', false], ['otlp.example.com', 'example.com:9999', true], ['notexample.com', 'example.com', true],
    ['localhost', '', false], ['127.0.0.1', '', false], ['[::1]', '', false], ['10.0.0.1', '10.0.0.1', false],
  ] as const)
    assert.equal(proxyFor(new URL(`http://${host}:4318`), { HTTP_PROXY: 'http://proxy:3128', NO_PROXY: noProxy }) !== undefined, proxied, `${host} ${noProxy}`);
  assert.equal(proxyFor(new URL('https://otlp.example.com'), { http_proxy: 'proxy:3128' }), undefined);
  assert.equal(proxyFor(new URL('https://otlp.example.com'), { https_proxy: 'proxy:3128' })?.href, 'http://proxy:3128/');
  // an http receiver through the proxy: the request to the proxy with the URL whole, and its credentials
  const got: { url: string; auth?: string; host?: string; method: string }[] = [];
  const proxy = createServer((req, res) => {
    got.push({ url: req.url!, auth: req.headers['proxy-authorization'], host: req.headers.host, method: req.method! });
    req.resume();
    req.on('end', () => res.end('{}'));
  });
  // and https by CONNECT: the tunnel to the receiver here, whatever the host
  const tlsTo: string[] = [];
  proxy.on('connect', (req, socket) => {
    got.push({ url: req.url!, auth: req.headers['proxy-authorization'], method: req.method! });
    if (!tlsPort) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    const to = netConnect(tlsPort, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      to.pipe(socket);
      socket.pipe(to);
    });
    to.on('close', () => socket.destroy());
    socket.on('close', () => to.destroy());
    tlsTo.push(req.url!);
  });
  let tlsPort = 0;
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
  const at = `127.0.0.1:${(proxy.address() as AddressInfo).port}`;
  const wait = async () => {};
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otlp.example.com:4318', HTTP_PROXY: `http://u%40x:p@${at}` }, wait), undefined);
    assert.deepEqual(got, [{ url: 'http://otlp.example.com:4318/v1/traces', auth: `Basic ${Buffer.from('u@x:p').toString('base64')}`, host: 'otlp.example.com:4318', method: 'POST' }]);
    // a proxy that refuses the tunnel: not sent, not retried
    assert.match((await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.example.com:4318', HTTPS_PROXY: `http://${at}` }, wait))!, /CONNECT with 403/);
    assert.equal(got.length, 2);
    assert.equal(got[1].url, 'otlp.example.com:4318');
    if (!openssl) return;
    const dir = mkdtempSync(join(tmpdir(), 'otlp-proxy-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=otlp.example.com', '-addext', 'subjectAltName=DNS:otlp.example.com'], { stdio: 'ignore' });
    const paths: string[] = [];
    const server = createHttpsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
      paths.push(req.url!);
      req.resume();
      req.on('end', () => res.end('{}'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    tlsPort = (server.address() as AddressInfo).port;
    try {
      // TLS to the receiver's name inside the tunnel
      assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.example.com:4318', HTTPS_PROXY: `http://${at}`, OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'c.pem') }, wait), undefined);
      assert.deepEqual(paths, ['/v1/traces']);
      assert.deepEqual(tlsTo, ['otlp.example.com:4318']);
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    proxy.closeAllConnections();
    await new Promise((r) => proxy.close(r));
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
    // grpc over TLS (h2 by ALPN), with the same certificates
    const h2 = createSecureHttp2Server({ key: readFileSync(join(dir, 'server.key')), cert: readFileSync(join(dir, 'server.pem')), ca: readFileSync(join(dir, 'client.pem')), requestCert: true, rejectUnauthorized: true });
    h2.on('stream', (stream: ServerHttp2Stream, headers) => {
      got.push(`${headers[':path']} ${(stream.session!.socket as TLSSocket).getPeerCertificate().subject?.CN}`);
      stream.resume();
      stream.on('end', () => {
        stream.respond({ ':status': 200, 'content-type': 'application/grpc', 'grpc-status': '0' }, { endStream: true });
      });
    });
    await new Promise<void>((r) => h2.listen(0, '127.0.0.1', r));
    try {
      assert.equal(await exportOtlp(body, { ...env, OTEL_EXPORTER_OTLP_ENDPOINT: `https://127.0.0.1:${(h2.address() as AddressInfo).port}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }, wait), undefined);
      assert.deepEqual(got.slice(1), ['/opentelemetry.proto.collector.trace.v1.TraceService/Export client']);
    } finally {
      await new Promise((r) => h2.close(r));
    }
  } finally {
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
});
