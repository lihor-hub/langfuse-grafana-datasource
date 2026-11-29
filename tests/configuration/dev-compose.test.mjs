import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

// Use the real Compose loader: resolves extends, interpolation, bind sources,
// port shorthand, and explicit overrides without starting services. Never print
// the model; callers must not run this against real credential-bearing env files.
function compose(overrides = {}) {
  const env = { ...process.env };
  for (const key of [
    'ANONYMOUS_AUTH_ENABLED',
    'DEVELOPMENT',
    'GF_SECURITY_ADMIN_PASSWORD',
    'GRAFANA_IMAGE',
    'GRAFANA_VERSION',
  ]) {
    delete env[key];
  }
  Object.assign(
    env,
    { LANGFUSE_E2E_PUBLIC_KEY: 'synthetic-config-public', LANGFUSE_E2E_SECRET: 'synthetic-config-secret' },
    overrides
  );
  const command = process.env.COMPOSE_BIN || 'docker';
  const prefix = process.env.COMPOSE_BIN ? [] : ['compose'];
  return JSON.parse(
    execFileSync(
      command,
      [...prefix, '--env-file', '/dev/null', '-f', 'docker-compose.yaml', 'config', '--format', 'json'],
      {
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
  ).services;
}

for (const development of ['false', 'true']) {
  test(`normalized development=${development} keeps local port and least-privilege mounts`, () => {
    const grafana = compose({ DEVELOPMENT: development }).grafana;
    assert.equal(grafana.build.args.development, development);
    assert.equal(grafana.build.args.anonymous_auth_enabled, 'false');
    assert.equal(grafana.ports.length, 1);
    assert.equal(grafana.ports[0].host_ip, '127.0.0.1');
    assert.equal(grafana.ports[0].published, '3000');
    assert.equal(grafana.ports[0].target, 3000);
    assert.equal(grafana.ports[0].protocol, 'tcp');
    assert.equal(grafana.user, undefined, 'inherit the non-root image user');
    assert.deepEqual(
      grafana.volumes
        .map(({ type, source, target, read_only }) => ({ type, source, target, read_only }))
        .sort((a, b) => a.target.localeCompare(b.target)),
      [
        { type: 'bind', source: resolve('provisioning'), target: '/etc/grafana/provisioning', read_only: true },
        {
          type: 'bind',
          source: resolve('dist'),
          target: '/var/lib/grafana/plugins/lihorhub-langfuse-datasource',
          read_only: true,
        },
      ]
    );
  });
}

test('normalized explicit anonymous opt-in changes authentication, not isolation or mount access', () => {
  const grafana = compose({ ANONYMOUS_AUTH_ENABLED: 'true' }).grafana;
  assert.equal(grafana.build.args.anonymous_auth_enabled, 'true');
  assert.equal(grafana.ports[0].host_ip, '127.0.0.1');
  assert(grafana.volumes.every((volume) => volume.read_only));
});

test('optional administrator bootstrap is passed only when supplied, without a stored password', () => {
  assert.equal(compose().grafana.environment.GF_SECURITY_ADMIN_PASSWORD ?? null, null);
  const bootstrap = 'synthetic-config-bootstrap';
  assert.equal(
    compose({ GF_SECURITY_ADMIN_PASSWORD: bootstrap }).grafana.environment.GF_SECURITY_ADMIN_PASSWORD === bootstrap,
    true
  );
});

test('direct image defaults match Compose and development supervisor inherits the non-root user', () => {
  const dockerfile = readFileSync('.config/Dockerfile', 'utf8');
  assert.match(dockerfile, /^ARG anonymous_auth_enabled=false$/m);
  assert.match(dockerfile, /^ENV GF_AUTH_ANONYMOUS_ORG_ROLE[ =]+["']?Viewer["']?$/m);
  assert.match(dockerfile, /^ENV GF_AUTH_ANONYMOUS_ENABLED[ =]+["']?\$\{anonymous_auth_enabled\}["']?$/m);
  assert.equal([...dockerfile.matchAll(/^USER\s+(\S+)$/gm)].at(-1)?.[1], '472');
  const supervisor = readFileSync('.config/supervisord/supervisord.conf', 'utf8');
  assert.doesNotMatch(supervisor, /^user\s*=/m);
  assert.match(supervisor, /^logfile=\/tmp\//m);
  assert.match(supervisor, /^pidfile=\/tmp\//m);
});
