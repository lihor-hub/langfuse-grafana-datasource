// Opt-in real-service audit. No HAR, trace, video, screenshots or raw payload logs.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { privateStorage, secretFreePredicate } from './local-real-checkpoint-safety.mjs';

const root = privateStorage(process.env.LANGFUSE_CHECKPOINT_STORAGE);
const state = JSON.parse(readFileSync(join(root, 'state.json'), 'utf8'));
const { secrets, langfuseUrl, grafanaUrl } = state;
const authorization = 'Basic ' + Buffer.from(`${secrets.publicKey}:${secrets.secretKey}`).toString('base64');
const secretChecks = [
  secretFreePredicate(secrets.publicKey, secrets.secretKey),
  ...Object.entries(secrets)
    .filter(([name]) => name !== 'publicKey')
    .map(([, value]) => secretFreePredicate('', value)),
];
const secretFree = (value) => secretChecks.every((safe) => safe(value));
const uid = 'local-real-checkpoint';
let phase = 'initialize';
let browser;
const evidence = { versions: { langfuse: '4.88.0', grafana: '13.3.2', plugin: '0.2.1' }, images: state.images };
const request = async (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(30000) });
const check = (condition) => assert(Boolean(condition), `Checkpoint assertion failed (${phase}).`);
const phaseStart = (value) => {
  phase = value;
  console.log(`Checking ${value}.`);
};
try {
  phaseStart('real authentication controls');
  const runtimeHealth = await (await request(langfuseUrl + '/api/public/health')).json();
  check(runtimeHealth.status === 'OK' && runtimeHealth.version === evidence.versions.langfuse);
  evidence.langfuseSourceRevision = '9eea2e60a1222936d78a28a0f0b2cafe690fc2a5';
  const unauthenticated = await request(langfuseUrl + '/api/public/projects');
  check(unauthenticated.status === 401);
  const projectsResponse = await request(langfuseUrl + '/api/public/projects', { headers: { authorization } });
  const projects = await projectsResponse.json();
  check(projectsResponse.status === 200 && projects.data.some((project) => project.id === 'checkpoint-project'));
  evidence.authentication = { withoutCredentials: unauthenticated.status, withCredentials: projectsResponse.status };

  phaseStart('Grafana process-side session setup');
  const login = await request(grafanaUrl + '/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ user: 'checkpoint', password: secrets.grafanaPassword }),
  });
  check(login.ok);
  const session = login.headers.getSetCookie().find((cookie) => cookie.startsWith('grafana_session='));
  check(session);
  const cookieValue = session.split(';')[0].slice('grafana_session='.length);
  const grafanaHeaders = { cookie: `grafana_session=${cookieValue}`, 'content-type': 'application/json' };
  const existing = await request(`${grafanaUrl}/api/datasources/uid/${uid}`, { headers: grafanaHeaders });
  if (existing.ok) {
    check(
      (await request(`${grafanaUrl}/api/datasources/uid/${uid}`, { method: 'DELETE', headers: grafanaHeaders })).ok
    );
  }
  const created = await request(grafanaUrl + '/api/datasources', {
    method: 'POST',
    headers: grafanaHeaders,
    body: JSON.stringify({
      uid,
      name: 'Synthetic real checkpoint',
      type: 'lihorhub-langfuse-datasource',
      access: 'proxy',
      url: '',
      jsonData: {},
    }),
  });
  check(created.ok);
  const health = await (await request(grafanaUrl + '/api/health')).json();
  check(health.version === evidence.versions.grafana);

  phaseStart('headless secure-settings save');
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ baseURL: grafanaUrl });
  await context.addCookies([
    { name: 'grafana_session', value: cookieValue, url: grafanaUrl, httpOnly: true, sameSite: 'Lax' },
  ]);
  const page = await context.newPage();
  page.setDefaultTimeout(60000);
  let legitimateSaves = 0;
  let authorizationHeaders = 0;
  let directLangfuseRequests = 0;
  let leaks = 0;
  let consoleMessages = 0;
  let responseBodies = 0;
  let browserModuleSha256;
  const pending = [];
  const probes = [];
  const proxyPaths = [];
  const audit = (value) => {
    if (!secretFree(value)) {
      leaks++;
    }
  };
  page.on('console', (message) => {
    consoleMessages++;
    audit(message.text());
  });
  page.on('pageerror', (error) => audit(error.message));
  page.on('request', (req) => {
    pending.push(
      (async () => {
        const headers = await req.allHeaders();
        if (headers.authorization) {
          authorizationHeaders++;
        }
        if (new URL(req.url()).origin === langfuseUrl || new URL(req.url()).hostname === 'web') {
          directLangfuseRequests++;
        }
        audit({ url: req.url(), headers });
        const body = req.postData();
        if (
          req.method() === 'PUT' &&
          new URL(req.url()).pathname === `/api/datasources/uid/${uid}` &&
          body?.includes(secrets.secretKey)
        ) {
          const data = JSON.parse(body);
          check(data.secureJsonData.basicAuthPassword === secrets.secretKey);
          legitimateSaves++;
          delete data.secureJsonData.basicAuthPassword;
          audit(data);
        } else {
          audit(body);
        }
        if (req.method() === 'GET' && new URL(req.url()).pathname.includes('/api/public/')) {
          proxyPaths.push(new URL(req.url()).pathname.split('/api/public/')[1]);
        }
      })()
    );
  });
  page.on('response', (res) => {
    pending.push(
      (async () => {
        audit(await res.allHeaders());
        if (new URL(res.url()).pathname === '/public/plugins/lihorhub-langfuse-datasource/module.js') {
          browserModuleSha256 = createHash('sha256')
            .update(await res.body())
            .digest('hex');
        }
        const type = res.headers()['content-type'] ?? '';
        if (!/(?:json|text|javascript)/.test(type)) {
          return;
        }
        let text;
        try {
          text = await res.text();
        } catch {
          return;
        }
        responseBodies++;
        audit(text);
        if (new URL(res.url()).pathname.endsWith('/api/public/v2/observations')) {
          const query = Object.fromEntries(new URL(res.url()).searchParams);
          const data = JSON.parse(text);
          check(res.status() === 200 && Array.isArray(data.data));
          check(query.fields === 'core' && query.limit === '1');
          check(Date.parse(query.toStartTime) - Date.parse(query.fromStartTime) === 3600000);
          check(Object.keys(query).sort().join(',') === 'fields,fromStartTime,limit,toStartTime');
          probes.push({
            status: res.status(),
            rows: data.data.length,
            fields: query.fields,
            limit: 1,
            windowSeconds: 3600,
          });
        }
      })()
    );
  });
  const configPath = `/connections/datasources/edit/${uid}`;
  await page.goto(configPath);
  await page.getByRole('textbox', { name: 'Langfuse base URL', exact: true }).fill('http://web:3000');
  await page.getByRole('textbox', { name: 'Langfuse public key', exact: true }).fill(secrets.publicKey);
  await page.getByLabel('Langfuse secret key', { exact: true }).fill(secrets.secretKey);
  await page.getByRole('button', { name: /Save & test/i }).click();
  await page.getByText('Connected to Langfuse v4 project checkpoint-project.', { exact: false }).waitFor();
  await page.waitForTimeout(500);
  await Promise.all(pending);
  check(probes.length === 1 && probes[0].rows === 0);
  check(proxyPaths.join(',') === 'projects,v2/observations');
  check(legitimateSaves === 1 && leaks === 0 && authorizationHeaders === 0 && directLangfuseRequests === 0);
  evidence.emptyProbe = probes[0];

  phaseStart('saved settings and browser boot data');
  const settings = await request(`${grafanaUrl}/api/datasources/uid/${uid}`, { headers: grafanaHeaders });
  const saved = await settings.json();
  check(settings.ok && saved.secureJsonFields.basicAuthPassword === true && secretFree(saved));
  await page.reload();
  await page.getByRole('textbox', { name: 'Langfuse base URL', exact: true }).waitFor();
  audit(await page.evaluate(() => JSON.stringify(window.grafanaBootData)));
  audit(await page.locator('body').textContent());
  audit(await page.locator('input').evaluateAll((inputs) => inputs.map((input) => input.value)));
  check(leaks === 0);

  phaseStart('setup-only synthetic ingestion outside plugin');
  const traceId = randomUUID().replaceAll('-', '');
  const observationId = randomUUID().replaceAll('-', '').slice(0, 16);
  const startTimeUnixNano = (BigInt(Date.now() - 1000) * 1000000n).toString();
  const endTimeUnixNano = (BigInt(Date.now()) * 1000000n).toString();
  const ingestion = await request(langfuseUrl + '/api/public/otel/v1/traces', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({
      resourceSpans: [
        {
          resource: { attributes: [{ key: 'service.name', value: { stringValue: 'synthetic-checkpoint' } }] },
          scopeSpans: [
            {
              scope: { name: 'synthetic-checkpoint' },
              spans: [
                {
                  traceId,
                  spanId: observationId,
                  name: 'synthetic-checkpoint-span',
                  kind: 1,
                  startTimeUnixNano,
                  endTimeUnixNano,
                  attributes: [{ key: 'langfuse.observation.type', value: { stringValue: 'span' } }],
                  status: { code: 1 },
                },
              ],
            },
          ],
        },
      ],
    }),
  });
  check(ingestion.ok);
  phaseStart('bounded polling for native OTLP ingestion');
  let seeded = false;
  for (let attempt = 0; attempt < 30; attempt++) {
    const query = new URLSearchParams({
      fields: 'core',
      limit: '1',
      fromStartTime: new Date(Date.now() - 3600000).toISOString(),
      toStartTime: new Date().toISOString(),
    });
    const response = await request(`${langfuseUrl}/api/public/v2/observations?${query}`, {
      headers: { authorization },
    });
    const data = await response.json();
    check(response.ok && Array.isArray(data.data));
    if (data.data.some((row) => row.id === observationId)) {
      seeded = true;
      break;
    }
    await new Promise((done) => setTimeout(done, 2000));
  }
  check(seeded);

  phaseStart('populated native Save & Test after reload');
  await page.getByRole('button', { name: /Save & test/i }).click();
  await page.getByText('Connected to Langfuse v4 project checkpoint-project.', { exact: false }).waitFor();
  await page.waitForTimeout(500);
  await Promise.all(pending);
  check(probes.length === 2 && probes[1].rows === 1);
  check(proxyPaths.join(',') === 'projects,v2/observations,projects,v2/observations');
  check(legitimateSaves === 1 && leaks === 0 && authorizationHeaders === 0 && directLangfuseRequests === 0);
  evidence.populatedProbe = probes[1];
  evidence.browser = {
    legitimateSecretSaveRequests: legitimateSaves,
    authorizationHeaders,
    directLangfuseRequests,
    leaks,
    checkedResponseBodies: responseBodies,
    checkedConsoleMessages: consoleMessages,
    savedSecureField: saved.secureJsonFields.basicAuthPassword,
  };
  await browser.close();
  browser = undefined;

  phaseStart('direct bounded read smoke');
  execFileSync(process.execPath, ['--test', 'tests/smoke/real-langfuse.test.mjs'], {
    env: {
      ...process.env,
      LANGFUSE_BASE_URL: langfuseUrl,
      LANGFUSE_PUBLIC_KEY: secrets.publicKey,
      LANGFUSE_SECRET_KEY: secrets.secretKey,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  evidence.directSmoke = 'passed';
  phaseStart('exact artifact provenance');
  evidence.pluginSourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  evidence.moduleSha256 = createHash('sha256').update(readFileSync('dist/module.js')).digest('hex');
  check(browserModuleSha256 === evidence.moduleSha256);
  const archive = 'artifacts/lihorhub-langfuse-datasource-0.2.1.zip';
  const packagedModule = execFileSync('unzip', ['-p', archive, 'lihorhub-langfuse-datasource/module.js']);
  check(createHash('sha256').update(packagedModule).digest('hex') === evidence.moduleSha256);
  evidence.archiveSha256 = createHash('sha256').update(readFileSync(archive)).digest('hex');
  evidence.browserModuleMatchesArtifact = true;
  phaseStart('owned service log review');
  let reviewedServiceLogs = 0;
  for (const service of Object.keys(state.images)) {
    const result = spawnSync('podman', ['logs', state.prefix + '-' + service], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
    });
    check(result.status === 0 && secretFree(result.stdout + result.stderr));
    reviewedServiceLogs++;
  }
  evidence.reviewedServiceLogs = reviewedServiceLogs;
  evidence.verifiedAt = new Date().toISOString();
  check(secretFree(evidence));
  writeFileSync(join(root, 'sanitized-evidence.json'), JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
  console.log('Real checkpoint passed. Sanitized evidence written; no raw browser captures retained.');
} catch {
  console.error(`Real checkpoint failed at: ${phase}. No raw exception or sensitive payload emitted.`);
  process.exitCode = 1;
} finally {
  if (browser) {
    await browser.close();
  }
}
