import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import { createSecureServer as createSecureHttp2Server, createServer as createHttp2Server, type ServerHttp2Stream } from 'node:http2';
import { createServer as createHttpsServer } from 'node:https';
import { connect as netConnect, createServer as createNetServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import type { TLSSocket } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { exportOtlp, httpRetryInfoOf, protobufFields, proxyFor, retryInfoOf, tracesToProtobuf } from '../src/otlp.ts';
import { tempDir } from './tmp.ts';

interface Got { url: string; headers: IncomingHttpHeaders; body: Buffer }

/** a receiver that answers each request with the next of answers (status, headers, body), the last again */
async function receiver(answers: [number, Record<string, string>?, (string | Buffer)?][]) {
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

const varint = (n: number) => {
  const out: number[] = [];
  for (; n > 127; n = Math.floor(n / 128)) out.push((n & 127) | 128);
  out.push(n);
  return Buffer.from(out);
};
const field = (tag: number, b: Buffer) => Buffer.concat([Buffer.from([tag]), varint(b.length), b]);
/** a google.rpc.Status of code with a RetryInfo (its delay: seconds and nanos; none without them), as grpc-status-details-bin carries it */
const statusWithRetry = (code: number, delay?: [number, number]) =>
  Buffer.concat([
    Buffer.from([0x08, code]),
    field(0x1a, Buffer.concat([field(0x0a, Buffer.from('type.googleapis.com/google.rpc.RetryInfo')), field(0x12, delay ? field(0x0a, Buffer.concat([Buffer.from([0x08]), varint(delay[0]), Buffer.from([0x10]), varint(delay[1])])) : Buffer.alloc(0))])),
  ]);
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
  // the schema URLs of a resource's spans and of a scope's, field 3 of each (§96: no test gave one)
  const field = ([n, , v]: [number, number, bigint | Uint8Array]) => (n === 3 ? Buffer.from(v as Uint8Array).toString() : n);
  const rs = protobufFields(protobufFields(tracesToProtobuf({ resourceSpans: [{ scopeSpans: [{ spans: [], schemaUrl: 'https://s/1' }], schemaUrl: 'https://r/1' }] }))[0][2] as Uint8Array);
  assert.deepEqual(rs.map(field), [2, 'https://r/1']);
  assert.deepEqual(protobufFields(rs[0][2] as Uint8Array).map(field), ['https://s/1']);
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
  // (an answer: its status, message, reply, and the status's details)
  const answers: [number, string?, Buffer?, Buffer?][] = [[14, 'try later', undefined, statusWithRetry(14, [1, 500_000_000])], [0, undefined, Buffer.from([0x0a, 0x02, 0x08, 0x01])], [3, 'bad'], [0], [8, 'full'], [8, 'full', undefined, statusWithRetry(8, [0, 250_000_000])], [0]];
  const server = createHttp2Server();
  server.on('stream', (stream: ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = [];
    stream.on('data', (c: Buffer) => chunks.push(c));
    stream.on('end', () => {
      got.push({ path: String(headers[':path']), headers: headers as IncomingHttpHeaders, body: Buffer.concat(chunks) });
      const [status, message, reply, details] = answers[Math.min(got.length - 1, answers.length - 1)];
      stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
      stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': String(status), ...(message ? { 'grpc-message': encodeURIComponent(message) } : {}), ...(details ? { 'grpc-status-details-bin': details.toString('base64').replace(/=+$/, '') } : {}) }));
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
    // at the delay its RetryInfo gives (the details unpadded base64, as grpc sends them)
    assert.deepEqual(waits, [1500]);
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
    // RESOURCE_EXHAUSTED: retried only with a RetryInfo (the server says it recovers), at its delay
    const env = { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${port}`, OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' };
    assert.equal(await exportOtlp(body, env, wait), `OTLP not sent to http://127.0.0.1:${port}: grpc status 8: full`);
    assert.equal(got.length, 5);
    assert.equal(await exportOtlp(body, env, wait), undefined);
    assert.equal(got.length, 7);
    assert.deepEqual(waits, [1500, 250]);
    // a RetryInfo without a delay (the back-off's), none, a status that does not parse
    assert.deepEqual(retryInfoOf(statusWithRetry(8)), {});
    assert.equal(retryInfoOf(Buffer.from([0x08, 0x08])), undefined);
    assert.equal(retryInfoOf(Buffer.from([0x1a, 0x05, 0x0a])), undefined);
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
  const onRequest = (req: IncomingMessage, res: ServerResponse) => {
    got.push({ url: req.url!, auth: req.headers['proxy-authorization'], host: req.headers.host, method: req.method! });
    req.resume();
    req.on('end', () => res.end('{}'));
  };
  const proxy = createServer(onRequest);
  // and https by CONNECT: the tunnel to the receiver here, whatever the host
  const tlsTo: string[] = [];
  const onConnect = (req: IncomingMessage, socket: Duplex) => {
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
  };
  proxy.on('connect', onConnect);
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
    const dir = tempDir('otlp-proxy-');
    // (the receiver's certificate, the https:// proxy's too: its address)
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=otlp.example.com', '-addext', 'subjectAltName=DNS:otlp.example.com,IP:127.0.0.1'], { stdio: 'ignore' });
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
      // a proxy over TLS (https://), its certificate checked by the CA: http to it with the URL whole, https by CONNECT
      const tproxy = createHttpsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, onRequest);
      tproxy.on('connect', onConnect);
      await new Promise<void>((r) => tproxy.listen(0, '127.0.0.1', r));
      const tat = `127.0.0.1:${(tproxy.address() as AddressInfo).port}`;
      try {
        got.length = 0;
        const ca = { OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'c.pem') };
        assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otlp.example.com:4318', HTTP_PROXY: `https://u:p@${tat}`, ...ca }, wait), undefined);
        assert.deepEqual(got, [{ url: 'http://otlp.example.com:4318/v1/traces', auth: `Basic ${Buffer.from('u:p').toString('base64')}`, host: 'otlp.example.com:4318', method: 'POST' }]);
        assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otlp.example.com:4318', HTTPS_PROXY: `https://${tat}`, ...ca }, wait), undefined);
        assert.deepEqual(paths, ['/v1/traces', '/v1/traces']);
        assert.equal(got.length, 2);
        // a proxy whose certificate the CA does not sign (none named: the system's): not sent, not retried
        assert.match((await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: 'http://otlp.example.com:4318', HTTP_PROXY: `https://${tat}` }, wait))!, /self[- ]signed|verify/i);
        assert.equal(got.length, 2);
      } finally {
        tproxy.closeAllConnections();
        await new Promise((r) => tproxy.close(r));
      }
    } finally {
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    proxy.closeAllConnections();
    await new Promise((r) => proxy.close(r));
  }
});

/**
 * a SOCKS5 server (RFC 1928, no auth or RFC 1929's name and password where auth is given) that
 * connects each CONNECT to port of 127.0.0.1, whatever its address; what it was asked, in asked.
 * together: its reply and what the target sends first (an h2c server's SETTINGS) in one write
 */
async function socksServer(port: () => number, auth?: [string, string], together = false) {
  const asked: { type: number; host: string; port: number; user?: string }[] = [];
  const server = createNetServer((c) => {
    let buf = Buffer.alloc(0);
    let step = 0;
    let user: string | undefined;
    c.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (step === 0 && buf.length >= 2 && buf.length >= 2 + buf[1]) {
        const methods = [...buf.subarray(2, 2 + buf[1])];
        buf = buf.subarray(2 + buf[1]);
        const m = auth ? 2 : 0;
        if (!methods.includes(m)) return c.end(Buffer.from([5, 0xff]));
        c.write(Buffer.from([5, m]));
        step = auth ? 1 : 2;
      }
      if (step === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
        const u = buf.subarray(2, 2 + buf[1]).toString();
        const pw = buf.subarray(3 + buf[1], 3 + buf[1] + buf[2 + buf[1]]).toString();
        buf = buf.subarray(3 + buf[1] + buf[2 + buf[1]]);
        if (u !== auth![0] || pw !== auth![1]) return c.end(Buffer.from([1, 1]));
        user = u;
        c.write(Buffer.from([1, 0]));
        step = 2;
      }
      if (step === 2 && buf.length >= 5) {
        const type = buf[3];
        const n = type === 1 ? 4 : type === 4 ? 16 : 1 + buf[4];
        if (buf.length < 4 + n + 2) return;
        const raw = buf.subarray(4, 4 + n);
        const host = type === 1 ? [...raw].join('.') : type === 4 ? (raw.toString('hex').match(/.{4}/g) ?? []).join(':') : raw.subarray(1).toString();
        asked.push({ type, host, port: buf.readUInt16BE(4 + n), ...(user ? { user } : {}) });
        buf = buf.subarray(4 + n + 2);
        step = 3;
        if (!port()) return c.end(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
        const reply = Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]);
        c.removeAllListeners('data');
        const to = netConnect(port(), '127.0.0.1', () => {
          const pipe = (first?: Buffer) => {
            c.write(first ? Buffer.concat([reply, first]) : reply);
            if (buf.length) to.write(buf);
            c.pipe(to);
            to.pipe(c);
          };
          if (together) to.once('data', pipe);
          else pipe();
        });
        to.on('close', () => c.destroy());
        c.on('close', () => to.destroy());
      }
    });
    c.on('error', () => {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { asked, at: `127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise((r) => server.close(r)) };
}

test('exportOtlp: through a SOCKS5 proxy (socks5://, socks5h://): the host by its name, an address as one; its name and password', async () => {
  const rec = await receiver([[200, {}, '{}']]);
  const recPort = Number(new URL(rec.base).port);
  let to = recPort;
  const open = await socksServer(() => to);
  const authed = await socksServer(() => to, ['u@x', 'p']);
  const wait = async () => {};
  const env = (endpoint: string, proxy: string, more: Record<string, string> = {}) => ({ OTEL_EXPORTER_OTLP_ENDPOINT: endpoint, HTTP_PROXY: proxy, HTTPS_PROXY: proxy, ...more });
  try {
    // http by the tunnel, not the URL whole: the request as to the receiver itself
    assert.equal(await exportOtlp(body, env('http://otlp.example.com:4318', `socks5h://${open.at}`), wait), undefined);
    assert.deepEqual(open.asked, [{ type: 3, host: 'otlp.example.com', port: 4318 }]);
    assert.equal(rec.got[0].url, '/v1/traces');
    assert.equal(rec.got[0].headers.host, 'otlp.example.com:4318');
    // socks5 too sends the name (as Go does); an address as an IPv4 or IPv6 one
    assert.equal(await exportOtlp(body, env('http://otlp.example.com:4318', `socks5://${open.at}`), wait), undefined);
    assert.equal(await exportOtlp(body, env('http://10.0.0.5:4318', `socks5://${open.at}`), wait), undefined);
    assert.equal(await exportOtlp(body, env('http://[2001:db8::1]:4318', `socks5://${open.at}`), wait), undefined);
    assert.deepEqual(open.asked.slice(1), [{ type: 3, host: 'otlp.example.com', port: 4318 }, { type: 1, host: '10.0.0.5', port: 4318 }, { type: 4, host: '2001:0db8:0000:0000:0000:0000:0000:0001', port: 4318 }]);
    assert.equal(rec.got.length, 4);
    // a name and password (percent-encoded in the URL); a wrong one, or none where one is asked for: not sent, not retried
    assert.equal(await exportOtlp(body, env('http://otlp.example.com:4318', `socks5://u%40x:p@${authed.at}`), wait), undefined);
    assert.deepEqual(authed.asked, [{ type: 3, host: 'otlp.example.com', port: 4318, user: 'u@x' }]);
    assert.match((await exportOtlp(body, env('http://otlp.example.com:4318', `socks5://u%40x:q@${authed.at}`), wait))!, /refused the name and password/);
    assert.match((await exportOtlp(body, env('http://otlp.example.com:4318', `socks5://${authed.at}`), wait))!, /took none of the methods offered/);
    // a CONNECT the proxy refuses: not sent, not retried
    to = 0;
    assert.match((await exportOtlp(body, env('http://otlp.example.com:4318', `socks5://${open.at}`), wait))!, /answered CONNECT with 5/);
    assert.equal(open.asked.length, 5);
    assert.equal(rec.got.length, 5);
    // a scheme that is none of these: not sent
    assert.match((await exportOtlp(body, env('http://otlp.example.com:4318', `socks4://${open.at}`), wait))!, /is not http, https, socks5 or socks5h/);
    // grpc (h2c) through it, the server's SETTINGS with the proxy's reply too
    const both = await socksServer(() => to, undefined, true);
    const h2 = createHttp2Server();
    h2.on('stream', (stream: ServerHttp2Stream) => {
      stream.resume();
      stream.on('end', () => {
        stream.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
        stream.on('wantTrailers', () => stream.sendTrailers({ 'grpc-status': '0' }));
        stream.end(Buffer.alloc(5));
      });
    });
    await new Promise<void>((r) => h2.listen(0, '127.0.0.1', r));
    to = (h2.address() as AddressInfo).port;
    try {
      assert.equal(await exportOtlp(body, env('http://otlp.example.com:4317', `socks5h://${open.at}`, { OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }), wait), undefined);
      assert.deepEqual(open.asked.at(-1), { type: 3, host: 'otlp.example.com', port: 4317 });
      assert.equal(await exportOtlp(body, env('http://otlp.example.com:4317', `socks5h://${both.at}`, { OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }), wait), undefined);
      assert.equal(both.asked.length, 1);
      // and an http proxy's: its CONNECT answer with them
      const connect = createServer();
      connect.on('connect', (_req: IncomingMessage, c: Duplex) => {
        const t = netConnect(to, '127.0.0.1');
        t.once('data', (first: Buffer) => {
          c.write(Buffer.concat([Buffer.from('HTTP/1.1 200 Connection Established\r\n\r\n'), first]));
          c.pipe(t);
          t.pipe(c);
        });
        t.on('close', () => c.destroy());
        c.on('close', () => t.destroy());
      });
      await new Promise<void>((r) => connect.listen(0, '127.0.0.1', r));
      try {
        assert.equal(await exportOtlp(body, env('http://otlp.example.com:4317', `http://127.0.0.1:${(connect.address() as AddressInfo).port}`, { OTEL_EXPORTER_OTLP_PROTOCOL: 'grpc' }), wait), undefined);
      } finally {
        connect.closeAllConnections();
        await new Promise((r) => connect.close(r));
      }
    } finally {
      await new Promise((r) => h2.close(r));
      await both.close();
    }
    if (!openssl) return;
    // https: TLS to the receiver's name inside the tunnel
    const dir = tempDir('otlp-socks-');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=otlp.example.com', '-addext', 'subjectAltName=DNS:otlp.example.com'], { stdio: 'ignore' });
    const paths: string[] = [];
    const server = createHttpsServer({ key: readFileSync(join(dir, 'k.pem')), cert: readFileSync(join(dir, 'c.pem')) }, (req, res) => {
      paths.push(req.url!);
      req.resume();
      req.on('end', () => res.end('{}'));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    to = (server.address() as AddressInfo).port;
    try {
      assert.equal(await exportOtlp(body, env('https://otlp.example.com:4318', `socks5h://${open.at}`, { OTEL_EXPORTER_OTLP_CERTIFICATE: join(dir, 'c.pem') }), wait), undefined);
      assert.deepEqual(paths, ['/v1/traces']);
    } finally {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    await rec.close();
    await open.close();
    await authed.close();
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
  // without a Retry-After, the delay of the answer's Status (its RetryInfo): protobuf, and JSON for http/json
  waits.length = 0;
  const status = await receiver([[503, { 'content-type': 'application/x-protobuf' }, statusWithRetry(14, [1, 500_000_000])], [429, { 'content-type': 'application/json' }, JSON.stringify({ code: 8, details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '0.25s' }] })], [200]]);
  try {
    assert.equal(await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: status.base, OTEL_EXPORTER_OTLP_TIMEOUT: '60000' }, wait), undefined);
    assert.deepEqual(waits, [1500, 250]);
  } finally {
    await status.close();
  }
  assert.deepEqual(httpRetryInfoOf(Buffer.from('{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo"}]}'), 'application/json'), {});
  assert.equal(httpRetryInfoOf(Buffer.from('{"code":8}'), 'application/json'), undefined);
  assert.equal(httpRetryInfoOf(Buffer.from('busy'), 'text/plain'), undefined);
  waits.length = 0;
  const said = await exportOtlp(body, { OTEL_EXPORTER_OTLP_ENDPOINT: bad.base, OTEL_EXPORTER_OTLP_TIMEOUT: '60000' }, wait);
  assert.match(said!, /^OTLP not sent to .*: .*ECONNREFUSED/);
  assert.equal(waits.length, 4);
});

test('exportOtlp: https with the CA, and the client certificate and key, the variables name', { skip: !openssl && 'no openssl' }, async () => {
  const dir = tempDir('otlp-tls-');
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
