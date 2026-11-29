// Optional deployment companion. Not imported, started or packaged by the plugin.
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { createHash, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';

const MAX_URL = 16384;
const MAX_HEADERS = 8192;
const MAX_BODY = 8 * 1024 * 1024;
const ROUTES = new Set([
  '/api/public/projects',
  '/api/public/v2/metrics',
  '/api/public/v2/observations',
  '/api/public/v3/scores',
]);
const SCORE_STRINGS = [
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
];
const OBS_GROUPS = ['core', 'basic', 'time', 'io', 'metadata', 'model', 'usage', 'prompt', 'metrics', 'trace_context'];
const hash = (value) => createHash('sha256').update(value).digest();
const basic = (user, password) => 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const only = (value, keys) => record(value) && Object.keys(value).every((key) => keys.includes(key));
const fail = () => {
  throw new Error('Invalid gateway configuration.');
};
const requireValue = (condition) => {
  if (!condition) {
    throw new Error('Invalid request.');
  }
};
const date = (value) =>
  typeof value === 'string' &&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value;
const range = (from, to) => date(from) && date(to) && Date.parse(from) < Date.parse(to);
const integer = (value, max) => typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number(value) <= max;
const groups = (value, allowed) =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.split(',').every((group) => allowed.includes(group)) &&
  new Set(value.split(',')).size === value.split(',').length;

export function readGatewayConfig(env = process.env) {
  try {
    // Node's own HTTP/native diagnostics can expose headers despite application silence.
    if (env.NODE_DEBUG || env.NODE_DEBUG_NATIVE || env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
      fail();
    }
    const raw = env.GATEWAY_UPSTREAM_URL;
    if (
      typeof raw !== 'string' ||
      raw.length > 2048 ||
      /[\\\s?#%]/.test(raw) ||
      !/^https?:\/\/[^/]+(?:\/[^/]+)*\/?$/.test(raw)
    ) {
      fail();
    }
    const upstream = new URL(raw);
    const prefix = upstream.pathname.replace(/\/$/, '');
    if (
      upstream.username ||
      upstream.password ||
      prefix.split('/').some((part) => part === '.' || part === '..') ||
      !/^(?:\/[A-Za-z0-9_.~-]+)*$/.test(prefix)
    ) {
      fail();
    }
    // Check the unnormalized path too: URL would erase literal dot segments.
    const rawPath = raw.match(/^https?:\/\/[^/]+(\/.*)?$/)?.[1] ?? '';
    if (rawPath.split('/').some((part) => part === '.' || part === '..')) {
      fail();
    }
    if (env.GATEWAY_ALLOW_LOOPBACK_HTTP !== undefined && !['true', 'false'].includes(env.GATEWAY_ALLOW_LOOPBACK_HTTP)) {
      fail();
    }
    if (
      upstream.protocol !== 'https:' &&
      !(
        upstream.protocol === 'http:' &&
        env.GATEWAY_ALLOW_LOOPBACK_HTTP === 'true' &&
        ['127.0.0.1', '[::1]'].includes(upstream.hostname) &&
        /^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::[1-9]\d{0,4})?(?:\/|$)/.test(raw)
      )
    ) {
      fail();
    }
    const ingressUser = env.GATEWAY_INGRESS_USER;
    const ingressPassword = env.GATEWAY_INGRESS_PASSWORD;
    const upstreamUser = env.GATEWAY_UPSTREAM_USER;
    const upstreamPassword = env.GATEWAY_UPSTREAM_PASSWORD;
    for (const user of [ingressUser, upstreamUser]) {
      if (typeof user !== 'string' || !/^[\x21-\x39\x3b-\x7e]{1,128}$/.test(user)) {
        fail();
      }
    }
    for (const password of [ingressPassword, upstreamPassword]) {
      if (typeof password !== 'string' || !/^[\x21-\x7e]{32,512}$/.test(password)) {
        fail();
      }
    }
    if (new Set([ingressUser, ingressPassword, upstreamUser, upstreamPassword]).size !== 4) {
      fail();
    }
    const host = env.GATEWAY_LISTEN_HOST ?? '127.0.0.1';
    // Explicit private interfaces support a deployer's isolated bridge/TLS front end;
    // unspecified/public/DNS binds are not configuration options.
    if (!(
      host === '127.0.0.1' ||
      host === '::1' ||
      (isIP(host) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(host))
    )) {
      fail();
    }
    const port = env.GATEWAY_LISTEN_PORT ?? '4810';
    const timeout = env.GATEWAY_TIMEOUT_MS ?? '30000';
    if (!integer(port, 65535) || !integer(timeout, 30000) || Number(timeout) < 100) {
      fail();
    }
    const ingressAuth = basic(ingressUser, ingressPassword);
    const upstreamAuth = basic(upstreamUser, upstreamPassword);
    // Usernames can legitimately appear as row data; passwords/pairs are secrets.
    const sensitive = [ingressPassword, upstreamPassword].flatMap((value) => [
      value,
      encodeURIComponent(value),
      Buffer.from(value).toString('base64'),
      Buffer.from(value).toString('base64url'),
    ]);
    sensitive.push(ingressAuth.slice(6), upstreamAuth.slice(6));
    return Object.freeze({
      host,
      port: Number(port),
      timeoutMs: Number(timeout),
      origin: upstream.origin,
      prefix,
      ingressHash: hash(ingressAuth),
      upstreamAuth,
      sensitive: Object.freeze(sensitive),
    });
  } catch {
    fail();
  }
}

function queryPolicy(target) {
  requireValue(typeof target === 'string' && /^[\x21-\x7e]+$/.test(target) && !/[#\\]/.test(target));
  const parts = target.split('?');
  requireValue(parts.length <= 2 && ROUTES.has(parts[0]));
  const path = parts[0];
  const params = new URLSearchParams();
  if (parts[1] !== undefined) {
    requireValue(parts[1].length > 0);
    for (const part of parts[1].split('&')) {
      const index = part.indexOf('=');
      requireValue(index > 0);
      const key = decodeURIComponent(part.slice(0, index).replaceAll('+', ' '));
      const value = decodeURIComponent(part.slice(index + 1).replaceAll('+', ' '));
      requireValue(!params.has(key));
      params.set(key, value);
    }
  }
  let maxRows;
  if (path === '/api/public/projects') {
    requireValue(params.size === 0);
  } else if (path === '/api/public/v2/metrics') {
    requireValue(params.size === 1 && params.has('query'));
    const value = JSON.parse(params.get('query'));
    requireValue(
      only(value, [
        'view',
        'metrics',
        'dimensions',
        'filters',
        'timeDimension',
        'orderBy',
        'config',
        'fromTimestamp',
        'toTimestamp',
      ])
    );
    requireValue(
      ['observations', 'scores-numeric', 'scores-categorical'].includes(value.view) &&
        range(value.fromTimestamp, value.toTimestamp)
    );
    requireValue(
      Array.isArray(value.metrics) &&
        value.metrics.length > 0 &&
        value.metrics.every(
          (metric) =>
            only(metric, ['measure', 'aggregation']) &&
            typeof metric.measure === 'string' &&
            typeof metric.aggregation === 'string'
        )
    );
    for (const key of ['dimensions', 'filters', 'orderBy']) {
      if (value[key] !== undefined) {
        requireValue(Array.isArray(value[key]) && value[key].every(record));
      }
    }
    if (value.timeDimension !== undefined) {
      requireValue(only(value.timeDimension, ['granularity']) && typeof value.timeDimension.granularity === 'string');
    }
    requireValue(
      only(value.config, ['row_limit', 'bins']) &&
        Number.isInteger(value.config.row_limit) &&
        value.config.row_limit >= 1 &&
        value.config.row_limit <= 1000
    );
    if (value.config.bins !== undefined) {
      requireValue(Number.isInteger(value.config.bins) && value.config.bins >= 1 && value.config.bins <= 100);
    }
    maxRows = value.config.row_limit;
    params.set('query', JSON.stringify(value));
  } else {
    const observations = path === '/api/public/v2/observations';
    const allowed = observations
      ? ['fields', 'limit', 'cursor', 'fromStartTime', 'toStartTime', 'filter']
      : [...SCORE_STRINGS, 'fields', 'valueMin', 'valueMax', 'limit', 'cursor', 'fromTimestamp', 'toTimestamp'];
    requireValue([...params.keys()].every((key) => allowed.includes(key)));
    requireValue(integer(params.get('limit'), observations ? 1000 : 100));
    maxRows = Number(params.get('limit'));
    requireValue(
      range(
        params.get(observations ? 'fromStartTime' : 'fromTimestamp'),
        params.get(observations ? 'toStartTime' : 'toTimestamp')
      )
    );
    if (params.has('cursor')) {
      requireValue(params.get('cursor').length > 0);
    }
    if (observations) {
      requireValue(groups(params.get('fields'), OBS_GROUPS) && params.get('fields').split(',').includes('core'));
      if (params.has('filter')) {
        const filters = JSON.parse(params.get('filter'));
        requireValue(Array.isArray(filters) && filters.every(record));
        params.set('filter', JSON.stringify(filters));
      }
    } else {
      if (params.has('fields')) {
        requireValue(groups(params.get('fields'), ['details', 'subject', 'annotation']));
      }
      for (const key of ['valueMin', 'valueMax']) {
        if (params.has(key)) {
          requireValue(params.get(key).trim() !== '' && Number.isFinite(Number(params.get(key))));
        }
      }
      for (const key of SCORE_STRINGS) {
        if (params.has(key)) {
          requireValue(params.get(key).length > 0 || key === 'value');
        }
      }
    }
  }
  params.sort();
  return { path, query: params.size ? '?' + params.toString() : '', maxRows };
}

function reply(res, status, retryAfter, challenge = false) {
  if (res.destroyed || res.writableEnded) {
    return;
  }
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    Connection: 'close',
    ...(challenge ? { 'WWW-Authenticate': 'Basic realm="read-only-gateway"' } : {}),
    ...(retryAfter ? { 'Retry-After': retryAfter } : {}),
  });
  res.end('{"message":"Gateway request failed."}');
}

export function createGateway(config) {
  let active = 0;
  let pendingLookups = 0;
  // Destroying a socket cannot cancel OS getaddrinfo work. Keep its separate
  // budget occupied until completion, rather than accumulating timed-out lookups.
  const lookup = (hostname, options, callback) => {
    if (pendingLookups >= 8) {
      queueMicrotask(() => callback(new Error('Resolver capacity exceeded.')));
      return;
    }
    pendingLookups++;
    try {
      dns.lookup(hostname, options, (...args) => {
        pendingLookups--;
        callback(...args);
      });
    } catch {
      pendingLookups--;
      queueMicrotask(() => callback(new Error('Resolver failed.')));
    }
  };
  const server = http.createServer(
    {
      maxHeaderSize: MAX_URL + MAX_HEADERS,
      headersTimeout: 5000,
      requestTimeout: 5000,
      connectionsCheckingInterval: 1000,
    },
    (req, res) => {
      // Transport errors must never become uncaught request/credential diagnostics.
      res.on('error', () => res.destroy());
      req.on('error', () => res.destroy());
      const raw = req.url ?? '';
      const counts = new Map();
      let headerBytes = 0;
      for (let i = 0; i < req.rawHeaders.length; i += 2) {
        const name = req.rawHeaders[i].toLowerCase();
        counts.set(name, (counts.get(name) ?? 0) + 1);
        headerBytes += Buffer.byteLength(req.rawHeaders[i]) + Buffer.byteLength(req.rawHeaders[i + 1]) + 4;
      }
      const authenticated = timingSafeEqual(hash(req.headers.authorization ?? ''), config.ingressHash);
      if (!authenticated || counts.get('authorization') !== 1) {
        reply(res, 401, undefined, true);
        return;
      }
      if (headerBytes > MAX_HEADERS || counts.size > 32) {
        reply(res, 431);
        return;
      }
      if (
        [...counts.values()].some((count) => count !== 1) ||
        counts.get('host') !== 1 ||
        !/^(?:[A-Za-z0-9.-]+|\[[0-9a-fA-F:]+\])(?::[0-9]{1,5})?$/.test(req.headers.host ?? '')
      ) {
        reply(res, 400);
        return;
      }
      if (req.method !== 'GET') {
        reply(res, 403);
        return;
      }
      if (
        [
          'transfer-encoding',
          'expect',
          'upgrade',
          'trailer',
          'x-http-method-override',
          'x-method-override',
          'x-http-method',
        ].some((name) => counts.has(name)) ||
        (counts.has('content-length') && req.headers['content-length'] !== '0')
      ) {
        reply(res, 400);
        return;
      }
      if (Buffer.byteLength(raw) > MAX_URL) {
        reply(res, 414);
        return;
      }
      let policy;
      try {
        policy = queryPolicy(raw);
      } catch {
        reply(res, 400);
        return;
      }
      if (Buffer.byteLength(config.prefix + policy.path + policy.query) > MAX_URL) {
        reply(res, 414);
        return;
      }
      if (active >= 8 || pendingLookups >= 8) {
        reply(res, 503);
        return;
      }
      active++;
      let outbound;
      let settled = false;
      const finish = () => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(deadline);
        active--;
        outbound?.destroy();
      };
      const expiresAt = performance.now() + config.timeoutMs;
      const deadline = setTimeout(() => {
        outbound?.destroy();
        reply(res, 504);
      }, config.timeoutMs);
      res.once('close', finish);
      res.once('finish', finish);
      req.once('aborted', finish);
      const transport = config.origin.startsWith('https:') ? https : http;
      try {
        outbound = transport.request(
          config.origin + config.prefix + policy.path + policy.query,
          {
            method: 'GET',
            lookup,
            agent: false,
            maxHeaderSize: MAX_HEADERS,
            rejectUnauthorized: true,
            headers: { Authorization: config.upstreamAuth, Accept: 'application/json', 'Accept-Encoding': 'identity' },
          },
          async (upstream) => {
            try {
              const status = upstream.statusCode ?? 502;
              if (status !== 200) {
                const safeStatus = [400, 401, 403, 404, 408, 413, 414, 422, 429, 500, 502, 503, 504].includes(status)
                  ? status
                  : 502;
                const retry = upstream.headers['retry-after'];
                reply(
                  res,
                  safeStatus,
                  status === 429 && typeof retry === 'string' && /^\d{1,4}$/.test(retry) && Number(retry) <= 3600
                    ? retry
                    : undefined
                );
                upstream.destroy();
                return;
              }
              requireValue(
                /^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(upstream.headers['content-type'] ?? '')
              );
              requireValue(
                !upstream.headers['content-encoding'] || upstream.headers['content-encoding'] === 'identity'
              );
              if (upstream.headers['content-length'] !== undefined) {
                requireValue(
                  /^\d+$/.test(upstream.headers['content-length']) &&
                    Number(upstream.headers['content-length']) <= MAX_BODY
                );
              }
              const chunks = [];
              let size = 0;
              for await (const chunk of upstream) {
                size += chunk.length;
                requireValue(size <= MAX_BODY);
                chunks.push(chunk);
              }
              if (settled || res.destroyed) {
                return;
              }
              const bytes = Buffer.concat(chunks, size);
              const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
              requireValue(!config.sensitive.some((value) => text.includes(value)));
              const value = JSON.parse(text);
              const canonical = JSON.stringify(value);
              requireValue(!config.sensitive.some((secret) => canonical.includes(JSON.stringify(secret).slice(1, -1))));
              requireValue(
                record(value) &&
                  Array.isArray(value.data) &&
                  value.data.every(record) &&
                  (policy.maxRows === undefined || value.data.length <= policy.maxRows)
              );
              if (performance.now() >= expiresAt) {
                reply(res, 504);
                return;
              }
              res.writeHead(200, {
                'Content-Type': 'application/json',
                'Cache-Control': 'no-store',
                'X-Content-Type-Options': 'nosniff',
                Connection: 'close',
              });
              res.end(bytes);
            } catch {
              upstream.destroy();
              reply(res, 502);
            }
          }
        );
        outbound.on('error', () => reply(res, 502));
        outbound.on('upgrade', (_response, socket) => {
          socket.destroy();
          reply(res, 502);
        });
        outbound.on('information', () => {
          outbound.destroy();
          reply(res, 502);
        });
        outbound.end();
      } catch {
        reply(res, 502);
      }
    }
  );
  server.maxHeadersCount = 0; // inspect all parsed headers, rather than silently truncating
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 16;
  server.setTimeout(config.timeoutMs + 1000, (socket) => socket.destroy());
  const rejectSocket = (socket, timeout = false) => {
    if (socket.destroyed || !socket.writable || socket.writableEnded) {
      return;
    }
    socket.once('error', () => socket.destroy());
    socket.end(
      (timeout ? 'HTTP/1.1 408 Request Timeout' : 'HTTP/1.1 400 Bad Request') +
        '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'
    );
  };
  server.on('clientError', (error, socket) => rejectSocket(socket, error.code === 'ERR_HTTP_REQUEST_TIMEOUT'));
  server.on('connect', (_req, socket) => rejectSocket(socket));
  server.on('upgrade', (_req, socket) => rejectSocket(socket));
  server.on('checkContinue', (_req, res) => reply(res, 400));
  server.on('checkExpectation', (_req, res) => reply(res, 400));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let config;
  try {
    config = readGatewayConfig();
  } catch {
    console.error('Invalid gateway configuration.');
    process.exitCode = 1;
  }
  if (config) {
    const server = createGateway(config);
    server.on('error', () => {
      console.error('Gateway failed to start.');
      process.exitCode = 1;
    });
    server.listen(config.port, config.host);
    for (const signal of ['SIGINT', 'SIGTERM']) {
      process.once(signal, () => {
        server.closeAllConnections();
        server.close();
      });
    }
  }
}
