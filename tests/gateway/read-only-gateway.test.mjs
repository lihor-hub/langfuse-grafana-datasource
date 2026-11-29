import assert from 'node:assert/strict';
import test from 'node:test';
import http from 'node:http';
import net from 'node:net';
import dns from 'node:dns';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { spawn, spawnSync } from 'node:child_process';
import { createGateway, readGatewayConfig } from '../../scripts/read-only-gateway.mjs';

const paths = [
  '/api/public/projects',
  '/api/public/v2/metrics',
  '/api/public/v2/observations',
  '/api/public/v3/scores',
];
const from = '2026-01-01T00:00:00.000Z';
const to = '2026-01-01T01:00:00.000Z';
const metrics = {
  view: 'observations',
  metrics: [{ measure: 'count', aggregation: 'count' }],
  dimensions: [],
  filters: [],
  config: { row_limit: 1 },
  fromTimestamp: from,
  toTimestamp: to,
};
const key = () => randomBytes(32).toString('hex');
const basic = (user, password) => 'Basic ' + Buffer.from(user + ':' + password).toString('base64');
const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
};
const close = async (server) => {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
};
const until = async (predicate) => {
  for (let i = 0; i < 100; i++) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(false, 'Fixture condition did not settle.');
};

async function fixture(
  t,
  respond = (_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ data: [], meta: { limit: 1 } }));
  },
  options = {}
) {
  const records = [];
  const upstream = http.createServer((req, res) => {
    records.push({ url: req.url, headers: req.headers });
    respond(req, res);
  });
  const port = await listen(upstream);
  const env = {
    GATEWAY_UPSTREAM_URL: `http://127.0.0.1:${port}/deployment`,
    GATEWAY_ALLOW_LOOPBACK_HTTP: 'true',
    GATEWAY_INGRESS_USER: 'synthetic-ingress',
    GATEWAY_INGRESS_PASSWORD: key(),
    GATEWAY_UPSTREAM_USER: 'synthetic-upstream',
    GATEWAY_UPSTREAM_PASSWORD: key(),
    ...options,
  };
  const gateway = createGateway(readGatewayConfig(env));
  const gatewayPort = await listen(gateway);
  t.after(async () => {
    await close(gateway);
    await close(upstream);
  });
  const auth = basic(env.GATEWAY_INGRESS_USER, env.GATEWAY_INGRESS_PASSWORD);
  const send = (path = paths[0], { method = 'GET', headers = {}, authenticated = true } = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: gatewayPort,
          path,
          method,
          headers: { ...(authenticated ? { Authorization: auth } : {}), ...headers },
        },
        (res) => {
          const chunks = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () =>
            resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() })
          );
        }
      );
      req.on('error', reject);
      req.end();
    });
  const raw = (target, method = 'GET', extra = '') =>
    new Promise((resolve, reject) => {
      const socket = net.connect(gatewayPort, '127.0.0.1', () =>
        socket.end(
          `${method} ${target} HTTP/1.1\r\nHost: synthetic.invalid\r\nAuthorization: ${auth}\r\n${extra}Connection: close\r\n\r\n`
        )
      );
      let text = '';
      socket.on('data', (chunk) => {
        text += chunk;
      });
      socket.on('end', () => resolve(Number(text.match(/^HTTP\/1\.[01] (\d+)/)?.[1] ?? 0)));
      socket.on('error', reject);
    });
  return { records, env, send, raw, gatewayPort };
}

const observationQuery = (cursor) =>
  new URLSearchParams({
    fields: 'core,basic,io,metadata',
    limit: '1',
    fromStartTime: from,
    toStartTime: to,
    filter: JSON.stringify([{ type: 'string', column: 'name', operator: '=', value: 'synthetic name' }]),
    ...(cursor === undefined ? {} : { cursor }),
  });

test('configuration fails closed with fixed errors; fixed target, distinct secrets and loopback defaults', () => {
  const env = {
    GATEWAY_UPSTREAM_URL: 'https://upstream.example.test/subpath',
    GATEWAY_INGRESS_USER: 'synthetic-ingress',
    GATEWAY_INGRESS_PASSWORD: key(),
    GATEWAY_UPSTREAM_USER: 'synthetic-upstream',
    GATEWAY_UPSTREAM_PASSWORD: key(),
  };
  const config = readGatewayConfig(env);
  assert.equal(config.host, '127.0.0.1');
  for (const bad of [
    'http://upstream.example.test',
    'https://user:password@upstream.example.test',
    'https://upstream.example.test/a/../b',
    'https://upstream.example.test/%2e',
    'https://upstream.example.test//a',
    'https://upstream.example.test/?secret=x',
  ]) {
    assert.throws(
      () => readGatewayConfig({ ...env, GATEWAY_UPSTREAM_URL: bad }),
      (error) => error.message === 'Invalid gateway configuration.'
    );
  }
  for (const patch of [
    { GATEWAY_UPSTREAM_URL: 'http://2130706433', GATEWAY_ALLOW_LOOPBACK_HTTP: 'true' },
    { GATEWAY_UPSTREAM_URL: 'http://localhost', GATEWAY_ALLOW_LOOPBACK_HTTP: 'true' },
    { NODE_DEBUG: 'http' },
    { NODE_DEBUG_NATIVE: '*' },
    { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { GATEWAY_INGRESS_USER: env.GATEWAY_UPSTREAM_PASSWORD },
    { GATEWAY_INGRESS_PASSWORD: '' },
    { GATEWAY_UPSTREAM_PASSWORD: env.GATEWAY_INGRESS_PASSWORD },
    { GATEWAY_LISTEN_HOST: '0.0.0.0' },
    { GATEWAY_TIMEOUT_MS: '999999' },
    { GATEWAY_ALLOW_LOOPBACK_HTTP: 'yes' },
  ]) {
    assert.throws(
      () => readGatewayConfig({ ...env, ...patch }),
      (error) => error.message === 'Invalid gateway configuration.'
    );
  }
  const child = spawnSync(process.execPath, ['scripts/read-only-gateway.mjs'], {
    env: { ...process.env, ...env, GATEWAY_UPSTREAM_URL: '' },
    encoding: 'utf8',
  });
  assert.equal(child.status, 1);
  assert.equal((child.stdout + child.stderr).includes(env.GATEWAY_INGRESS_PASSWORD), false);
  assert.equal(child.stderr.trim(), 'Invalid gateway configuration.');
});

test('missing, incorrect and duplicate ingress auth never contact upstream', async (t) => {
  const f = await fixture(t);
  assert.equal((await f.send(paths[0], { authenticated: false })).status, 401);
  assert.equal((await f.send(paths[0], { headers: { Authorization: 'Basic invalid' } })).status, 401);
  assert([400, 401].includes(await f.raw(paths[0], 'GET', 'Authorization: Basic invalid\r\n')));
  assert.equal(f.records.length, 0);
});

test('all methods except GET, tunnels, upgrades and bodies are denied with no upstream contact', async (t) => {
  const f = await fixture(t);
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT']) {
    assert([400, 403, 405].includes(await f.raw(paths[0], method)));
  }
  for (const header of [
    'Content-Length: 1\r\n',
    'Transfer-Encoding: chunked\r\n',
    'Expect: 100-continue\r\n',
    'Upgrade: websocket\r\n',
    'X-HTTP-Method-Override: POST\r\n',
  ]) {
    assert([400, 403, 405].includes(await f.raw(paths[0], 'GET', header)));
  }
  assert.equal(f.records.length, 0);
});

test('raw traversal, alternate encodings, absolute targets and wildcard paths fail before normalization', async (t) => {
  const f = await fixture(t);
  for (const path of [
    '*',
    'http://synthetic.invalid/api/public/projects',
    '//synthetic.invalid/api/public/projects',
    '/api/public/./projects',
    '/api/public/x/../projects',
    '/api/public/%2e/projects',
    '/api%2fpublic/projects',
    '/api/public/%252e%252e/projects',
    '/api/public/projects/',
    '/api\\public/projects',
    '/api/public/projects#fragment',
    '/api/public/projects?x=%GG',
    '/api/public/projects?x=%C0%AF',
  ]) {
    assert([400, 403, 404].includes(await f.raw(path)));
  }
  assert.equal(f.records.length, 0);
});

test('query keys, duplicates, types, encoding and URL/header limits fail closed', async (t) => {
  const f = await fixture(t);
  for (const path of [
    paths[0] + '?query=x',
    paths[1] + '?query=[]',
    paths[1] + '?query={}',
    paths[1] + '?query=null',
    paths[2] + '?limit=1&limit=2',
    paths[2] + '?limit=1&%6cimit=2',
    paths[2] + '?limit=1001',
    paths[2] + '?limit=NaN',
    paths[3] + '?url=https%3A%2F%2Fsynthetic.invalid',
    paths[2] + '?' + observationQuery() + '&unknown=x',
  ]) {
    assert.equal((await f.send(path)).status, 400);
  }
  assert.equal((await f.send(paths[0] + '?' + 'a'.repeat(17000))).status, 414);
  assert.equal(await f.raw(paths[0], 'GET', 'X-Padding: ' + 'a'.repeat(9000) + '\r\n'), 431);
  assert.equal(f.records.length, 0);
});

test('four allowed endpoints retain actual typed wire shapes, subpath and exact opaque cursors', async (t) => {
  const f = await fixture(t);
  const cursor = 'opaque +/%?&=雪';
  const scores = new URLSearchParams({
    limit: '100',
    cursor,
    fields: 'details,subject,annotation',
    fromTimestamp: from,
    toTimestamp: to,
    name: 'synthetic score',
    source: 'API,EVAL',
    dataType: 'NUMERIC',
    valueMin: '-1.25',
    valueMax: '9',
    traceId: 'synthetic-trace',
    observationId: 'synthetic-observation',
  });
  for (const path of [
    paths[0],
    paths[1] + '?' + new URLSearchParams({ query: JSON.stringify(metrics) }),
    paths[2] + '?' + observationQuery(cursor),
    paths[3] + '?' + scores,
  ]) {
    assert.equal((await f.send(path)).status, 200);
  }
  assert.equal(f.records.length, 4);
  assert(f.records.every((record) => record.url.startsWith('/deployment/api/public/')));
  for (const record of f.records.slice(2)) {
    assert.equal(new URL(record.url, 'http://synthetic.invalid').searchParams.get('cursor') === cursor, true);
  }
  const query = new URL(f.records[2].url, 'http://synthetic.invalid').searchParams;
  assert.deepEqual([...query.keys()], [...query.keys()].sort());
  assert.equal(JSON.parse(query.get('filter'))[0].value, 'synthetic name');
});

test('field groups, advanced filters, score filters and all metrics views remain available', async (t) => {
  const f = await fixture(t);
  const observations = observationQuery();
  observations.set('fields', 'core,basic,time,io,metadata,model,usage,prompt,metrics,trace_context');
  observations.set('limit', '1000');
  observations.set(
    'filter',
    JSON.stringify([
      {
        type: 'stringOptions',
        column: 'type',
        operator: 'any of',
        value: [
          'GENERATION',
          'SPAN',
          'EVENT',
          'AGENT',
          'TOOL',
          'CHAIN',
          'RETRIEVER',
          'EVALUATOR',
          'EMBEDDING',
          'GUARDRAIL',
        ],
      },
      { type: 'datetime', column: 'startTime', operator: '>=', value: from },
    ])
  );
  assert.equal((await f.send(paths[2] + '?' + observations)).status, 200);
  for (const view of ['observations', 'scores-numeric', 'scores-categorical']) {
    const query = {
      ...metrics,
      view,
      dimensions: [{ field: 'environment' }],
      filters: [{ type: 'string', column: 'name', operator: '=', value: 'synthetic' }],
      timeDimension: { granularity: 'hour' },
      orderBy: [{ field: 'count_count', direction: 'desc' }],
      config: { row_limit: 1000, bins: 100 },
    };
    assert.equal((await f.send(paths[1] + '?' + new URLSearchParams({ query: JSON.stringify(query) }))).status, 200);
  }
  for (const filter of [
    'id',
    'name',
    'source',
    'dataType',
    'environment',
    'configId',
    'queueId',
    'authorUserId',
    'traceId',
    'observationId',
    'sessionId',
    'experimentId',
    'value',
  ]) {
    const query = new URLSearchParams({ limit: '100', fromTimestamp: from, toTimestamp: to, [filter]: 'synthetic' });
    assert.equal((await f.send(paths[3] + '?' + query)).status, 200);
  }
});

test('ingress headers are discarded, server auth is independent and response headers are narrow', async (t) => {
  const f = await fixture(t, (_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Set-Cookie': 'synthetic-private-cookie',
      'X-Confidential': 'synthetic-private-header',
      Location: 'https://synthetic.invalid',
    });
    res.end('{"data":[]}');
  });
  const result = await f.send(paths[0], {
    headers: {
      Host: 'untrusted.invalid',
      Cookie: 'synthetic-private-cookie',
      'X-Target': 'https://synthetic.invalid',
      'X-Forwarded-Authorization': 'synthetic-ingress',
    },
  });
  assert.equal(result.status, 200);
  const headers = f.records[0].headers;
  assert.equal(headers.authorization === basic(f.env.GATEWAY_UPSTREAM_USER, f.env.GATEWAY_UPSTREAM_PASSWORD), true);
  for (const name of ['cookie', 'x-target', 'x-forwarded-authorization']) {
    assert.equal(headers[name], undefined);
  }
  for (const name of ['set-cookie', 'x-confidential', 'location', 'www-authenticate']) {
    assert.equal(result.headers[name], undefined);
  }
  assert.equal(result.headers['cache-control'], 'no-store');
});

test('all redirects are blocked and redirect targets receive neither contacts nor credentials', async (t) => {
  let contacts = 0;
  const target = http.createServer((_req, res) => {
    contacts++;
    res.end();
  });
  const port = await listen(target);
  t.after(() => close(target));
  for (const status of [301, 302, 303, 307, 308]) {
    const f = await fixture(t, (_req, res) => {
      res.writeHead(status, { Location: `http://127.0.0.1:${port}/redirect`, 'Content-Type': 'application/json' });
      res.end('{"data":[]}');
    });
    assert.equal((await f.send()).status, 502);
  }
  assert.equal(contacts, 0);
});

test('error statuses/text/authentication headers are sanitized, with only bounded numeric retry delay', async (t) => {
  for (const status of [400, 401, 403, 404, 422, 429, 500, 503]) {
    const f = await fixture(t, (_req, res) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'WWW-Authenticate': 'synthetic-private',
        'Retry-After': status === 429 ? '2' : 'https://synthetic.invalid',
      });
      res.end('synthetic-confidential-upstream-error');
    });
    const result = await f.send();
    assert.equal(result.status, status);
    assert.equal(result.text.includes('synthetic-confidential'), false);
    assert.equal(result.headers['www-authenticate'], undefined);
    assert.equal(result.headers['retry-after'], status === 429 ? '2' : undefined);
  }
});

test('untrusted success shape/type/encoding, reflected credentials and oversized bodies are rejected', async (t) => {
  for (const [type, body, encoding] of [
    ['text/html', '{"data":[]}', undefined],
    ['application/json', 'invalid JSON', undefined],
    ['application/json', '{"data":{}}', undefined],
    ['application/json', '{"data":[]}', 'gzip'],
  ]) {
    const f = await fixture(t, (_req, res) => {
      res.writeHead(200, { 'Content-Type': type, ...(encoding ? { 'Content-Encoding': encoding } : {}) });
      res.end(body);
    });
    assert.equal((await f.send()).status, 502);
  }
  let reflected;
  const f = await fixture(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ reflected }] }));
  });
  reflected = f.env.GATEWAY_UPSTREAM_PASSWORD;
  const result = await f.send();
  assert.equal(result.status, 502);
  assert.equal(result.text.includes(reflected), false);
  const large = await fixture(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.write('{"data":[{"text":"');
    res.end('x'.repeat(8 * 1024 * 1024) + '"}]}');
  });
  assert.equal((await large.send()).status, 502);
});

test('timeout and downstream disconnect abort upstream work and release capacity', async (t) => {
  let closed = 0;
  const f = await fixture(
    t,
    (_req, res) => {
      res.on('close', () => closed++);
    },
    { GATEWAY_TIMEOUT_MS: '100' }
  );
  assert.equal((await f.send()).status, 504);
  await until(() => closed === 1);
  const req = http.request({
    host: '127.0.0.1',
    port: f.gatewayPort,
    path: paths[0],
    headers: { Authorization: basic(f.env.GATEWAY_INGRESS_USER, f.env.GATEWAY_INGRESS_PASSWORD) },
  });
  req.on('error', () => {});
  req.end();
  await until(() => f.records.length === 2);
  req.destroy();
  await until(() => closed === 2);
});

test('concurrency is capped without an unbounded upstream queue', async (t) => {
  const responses = [];
  const f = await fixture(t, (_req, res) => responses.push(res));
  const pending = Array.from({ length: 8 }, () => f.send());
  await until(() => responses.length === 8);
  assert.equal((await f.send()).status, 503);
  assert.equal(f.records.length, 8);
  for (const res of responses) {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"data":[]}');
  }
  assert((await Promise.all(pending)).every((result) => result.status === 200));
});

test('running CLI emits no request, query, header, error-body or credential logs', async (t) => {
  const f = await fixture(t);
  const reservation = http.createServer();
  const port = await listen(reservation);
  await close(reservation);
  const child = spawn(process.execPath, ['scripts/read-only-gateway.mjs'], {
    env: { ...process.env, ...f.env, GATEWAY_LISTEN_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
  });
  const call = (path, auth) =>
    new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path, headers: auth ? { Authorization: auth } : {} }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      });
      req.on('error', reject);
    });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      ready = (await call(paths[0])) === 401;
      if (ready) {
        break;
      }
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert(ready);
  const auth = basic(f.env.GATEWAY_INGRESS_USER, f.env.GATEWAY_INGRESS_PASSWORD);
  assert.equal(await call(paths[0], auth), 200);
  assert.equal(await call(paths[0] + '?private=' + f.env.GATEWAY_UPSTREAM_PASSWORD, auth), 400);
  child.kill('SIGTERM');
  await once(child, 'exit');
  assert.equal(output.length, 0);
});

test('timed-out DNS work stays bounded until the resolver actually completes', async (t) => {
  const callbacks = [];
  const f = await fixture(t, undefined, {
    GATEWAY_UPSTREAM_URL: 'https://upstream.example.test',
    GATEWAY_TIMEOUT_MS: '100',
  });
  let failImmediately = false;
  t.mock.method(dns, 'lookup', (_hostname, _options, callback) => {
    if (failImmediately) {
      queueMicrotask(() => callback(Object.assign(new Error('Synthetic resolver failure.'), { code: 'ENOTFOUND' })));
    } else {
      callbacks.push(callback);
    }
  });
  const pending = Array.from({ length: 8 }, () => f.send());
  assert((await Promise.all(pending)).every((result) => result.status === 504));
  assert.equal(callbacks.length, 8);
  assert.equal((await f.send()).status, 503);
  assert.equal(callbacks.length, 8);
  for (const callback of callbacks) {
    callback(Object.assign(new Error('Synthetic resolver failure.'), { code: 'ENOTFOUND' }));
  }
  failImmediately = true;
  assert.equal((await f.send()).status, 502);
  assert.equal(f.records.length, 0);
});

test('connection cap drops excess peers without upstream work', async (t) => {
  const f = await fixture(t);
  const peers = [];
  t.after(() => {
    for (const socket of peers) {
      socket.destroy();
    }
  });
  for (let i = 0; i < 64; i++) {
    const socket = net.connect(f.gatewayPort, '127.0.0.1');
    socket.on('error', () => {});
    peers.push(socket);
    await once(socket, 'connect');
    socket.write('GET /api/public/projects HTTP/1.1\r\nHost: synthetic.invalid\r\n');
  }
  const extra = net.connect(f.gatewayPort, '127.0.0.1');
  peers.push(extra);
  const closed = new Promise((resolve) => extra.once('close', resolve));
  extra.on('error', () => {});
  await Promise.race([
    closed,
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error('Connection cap did not close peer.')), 2000).unref()
    ),
  ]);
  assert.equal(f.records.length, 0);
});

test('incomplete headers expire without authenticating or contacting upstream', async (t) => {
  const f = await fixture(t);
  const socket = net.connect(f.gatewayPort, '127.0.0.1');
  t.after(() => socket.destroy());
  let response = '';
  socket.on('data', (chunk) => {
    response += chunk;
  });
  await once(socket, 'connect');
  socket.write('GET /api/public/projects HTTP/1.1\r\nHost: synthetic.invalid\r\n');
  await Promise.race([
    once(socket, 'close'),
    new Promise((_resolve, reject) =>
      setTimeout(() => reject(new Error('Header deadline did not close peer.')), 8500).unref()
    ),
  ]);
  assert.equal(response.startsWith('HTTP/1.1 408'), true);
  assert.equal(f.records.length, 0);
});

test('canonical expansion is bounded before upstream contact', async (t) => {
  const f = await fixture(t);
  const target = paths[2] + '?' + observationQuery() + '&cursor=' + '/'.repeat(10000);
  assert.equal((await f.send(target)).status, 414);
  assert.equal(f.records.length, 0);
});

test('malformed upstream headers and UTF-8 are fixed errors without confidential echo', async (t) => {
  const raw = net.createServer((socket) =>
    socket.once('data', () =>
      socket.end('HTTP/1.1 200 OK\r\nBad\x01Name: synthetic-confidential\r\nContent-Length: 11\r\n\r\n{"data":[]}')
    )
  );
  const port = await listen(raw);
  t.after(() => close(raw));
  const f = await fixture(t, undefined, { GATEWAY_UPSTREAM_URL: `http://127.0.0.1:${port}` });
  const result = await f.send();
  assert.equal(result.status, 502);
  assert.equal(result.text.includes('synthetic-confidential'), false);
  const invalidUtf8 = await fixture(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(Buffer.from([0xff]));
  });
  assert.equal((await invalidUtf8.send()).status, 502);
});

test('decoded credential reflections and excessive rows are rejected', async (t) => {
  let body;
  const f = await fixture(t, (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(body);
  });
  const escaped = [...f.env.GATEWAY_UPSTREAM_PASSWORD]
    .map((char) => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'))
    .join('');
  body = '{"data":[{"text":"' + escaped + '"}]}';
  assert.equal((await f.send()).status, 502);
  body = '{"data":[{},{}]}';
  assert.equal((await f.send(paths[2] + '?' + observationQuery())).status, 502);
});

test('slow downstream output retains its concurrency slot until delivery or disconnect', async (t) => {
  const held = [];
  let first = true;
  const f = await fixture(t, (_req, res) => {
    if (first) {
      first = false;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ text: 'x'.repeat(7 * 1024 * 1024) }] }));
    } else {
      held.push(res);
    }
  });
  const slowResponse = await new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port: f.gatewayPort,
        path: paths[0],
        headers: { Authorization: basic(f.env.GATEWAY_INGRESS_USER, f.env.GATEWAY_INGRESS_PASSWORD) },
      },
      resolve
    );
    req.on('error', reject);
  });
  const pending = Array.from({ length: 7 }, () => f.send());
  await until(() => held.length === 7);
  assert.equal((await f.send()).status, 503);
  slowResponse.resume();
  await once(slowResponse, 'end');
  for (const res of held) {
    res.setHeader('Content-Type', 'application/json');
    res.end('{"data":[]}');
  }
  assert((await Promise.all(pending)).every((result) => result.status === 200));
});
