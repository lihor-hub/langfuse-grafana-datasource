// Opt-in disposable real services for issue #2. No plugin runtime imports.
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createServer, createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { privateStorage } from './local-real-checkpoint-safety.mjs';

const root = privateStorage(process.env.LANGFUSE_CHECKPOINT_STORAGE);
const stateFile = join(root, 'state.json');
const imageReferences = JSON.parse(
  readFileSync(new URL('../tests/smoke/local-real-images.json', import.meta.url), 'utf8')
);
const podman = (...args) => execFileSync('podman', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const save = (path, data) => writeFileSync(path, data, { mode: 0o600 });
const envFile = (name, values) => {
  const path = join(root, name + '.env');
  save(
    path,
    Object.entries(values)
      .map(([key, value]) => `${key}=${value}`)
      .join('\n') + '\n'
  );
  return path;
};
const token = () => randomBytes(32).toString('hex');
let state;
try {
  if (process.argv[2] === 'pull') {
    for (const reference of Object.values(imageReferences)) {
      podman('pull', reference);
    }
    console.log('Pulled only the digest-pinned checkpoint images.');
  } else if (process.argv[2] === 'prepare') {
    if (existsSync(stateFile)) {
      throw new Error('state already exists');
    }
    for (const port of [18300, 18301]) {
      await new Promise((accept, reject) => {
        const server = createServer();
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => server.close(accept));
      });
    }
    const prefix = 'lf-checkpoint-' + randomBytes(4).toString('hex');
    const secrets = {
      postgres: token(),
      clickhouse: token(),
      redis: token(),
      minio: token(),
      salt: token(),
      encryption: token(),
      nextauth: token(),
      publicKey: 'pk-lf-' + token(),
      secretKey: 'sk-lf-' + token(),
      userPassword: token(),
      grafanaPassword: token(),
    };
    const images = {};
    for (const [name, reference] of Object.entries(imageReferences)) {
      const info = JSON.parse(podman('image', 'inspect', reference))[0];
      if (!reference.endsWith('@' + info.Digest)) {
        throw new Error('image digest mismatch');
      }
      images[name] = reference;
      if (info.Architecture !== 'amd64') {
        throw new Error('This image lock is Linux amd64 only');
      }
      if (
        ['web', 'worker'].includes(name) &&
        (info.Labels['org.opencontainers.image.version'] !== '4.88.0' ||
          info.Labels['org.opencontainers.image.revision'] !== '9eea2e60a1222936d78a28a0f0b2cafe690fc2a5')
      ) {
        throw new Error('Langfuse version/revision mismatch');
      }
    }
    state = { prefix, images, secrets, langfuseUrl: 'http://127.0.0.1:18300', grafanaUrl: 'http://127.0.0.1:18301' };
    save(stateFile, JSON.stringify(state));
    envFile('postgres', { POSTGRES_USER: 'postgres', POSTGRES_DB: 'langfuse', POSTGRES_PASSWORD: secrets.postgres });
    envFile('clickhouse', {
      CLICKHOUSE_DB: 'default',
      CLICKHOUSE_USER: 'checkpoint',
      CLICKHOUSE_PASSWORD: secrets.clickhouse,
    });
    envFile('minio', { MINIO_ROOT_USER: 'checkpoint', MINIO_ROOT_PASSWORD: secrets.minio });
    envFile('redis', {});
    save(
      join(root, 'redis.conf'),
      `bind 0.0.0.0\nrequirepass ${secrets.redis}\nmaxmemory 256mb\nmaxmemory-policy noeviction\n`
    );
    const common = {
      DATABASE_URL: `postgresql://postgres:${secrets.postgres}@postgres:5432/langfuse`,
      NEXTAUTH_URL: state.langfuseUrl,
      SALT: secrets.salt,
      ENCRYPTION_KEY: secrets.encryption,
      TELEMETRY_ENABLED: 'false',
      LANGFUSE_ENABLE_EXPERIMENTAL_FEATURES: 'false',
      CLICKHOUSE_MIGRATION_URL: 'clickhouse://clickhouse:9000',
      CLICKHOUSE_URL: 'http://clickhouse:8123',
      CLICKHOUSE_USER: 'checkpoint',
      CLICKHOUSE_PASSWORD: secrets.clickhouse,
      CLICKHOUSE_CLUSTER_ENABLED: 'false',
      REDIS_HOST: 'redis',
      REDIS_PORT: '6379',
      REDIS_AUTH: secrets.redis,
      REDIS_TLS_ENABLED: 'false',
      LANGFUSE_S3_EVENT_UPLOAD_BUCKET: 'langfuse',
      LANGFUSE_S3_EVENT_UPLOAD_REGION: 'auto',
      LANGFUSE_S3_EVENT_UPLOAD_ACCESS_KEY_ID: 'checkpoint',
      LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY: secrets.minio,
      LANGFUSE_S3_EVENT_UPLOAD_ENDPOINT: 'http://minio:9000',
      LANGFUSE_S3_EVENT_UPLOAD_FORCE_PATH_STYLE: 'true',
      LANGFUSE_S3_EVENT_UPLOAD_PREFIX: 'events/',
      LANGFUSE_S3_MEDIA_UPLOAD_BUCKET: 'langfuse',
      LANGFUSE_S3_MEDIA_UPLOAD_REGION: 'auto',
      LANGFUSE_S3_MEDIA_UPLOAD_ACCESS_KEY_ID: 'checkpoint',
      LANGFUSE_S3_MEDIA_UPLOAD_SECRET_ACCESS_KEY: secrets.minio,
      LANGFUSE_S3_MEDIA_UPLOAD_ENDPOINT: 'http://minio:9000',
      LANGFUSE_S3_MEDIA_UPLOAD_INTERNAL_ENDPOINT: 'http://minio:9000',
      LANGFUSE_S3_MEDIA_UPLOAD_FORCE_PATH_STYLE: 'true',
      LANGFUSE_S3_BATCH_EXPORT_ENABLED: 'false',
      LANGFUSE_AI_GATEWAY_ENABLED: 'false',
      LANGFUSE_LOG_LEVEL: 'error',
      NODE_OPTIONS: '--max-old-space-size=2048',
    };
    envFile('worker', common);
    envFile('web', {
      ...common,
      NEXTAUTH_SECRET: secrets.nextauth,
      LANGFUSE_INIT_ORG_ID: 'checkpoint-org',
      LANGFUSE_INIT_ORG_NAME: 'Synthetic checkpoint',
      LANGFUSE_INIT_PROJECT_ID: 'checkpoint-project',
      LANGFUSE_INIT_PROJECT_NAME: 'Synthetic checkpoint',
      LANGFUSE_INIT_PROJECT_PUBLIC_KEY: secrets.publicKey,
      LANGFUSE_INIT_PROJECT_SECRET_KEY: secrets.secretKey,
      LANGFUSE_INIT_USER_EMAIL: 'checkpoint@example.invalid',
      LANGFUSE_INIT_USER_NAME: 'Synthetic user',
      LANGFUSE_INIT_USER_PASSWORD: secrets.userPassword,
    });
    envFile('grafana', {
      GF_SECURITY_ADMIN_USER: 'checkpoint',
      GF_SECURITY_ADMIN_PASSWORD: secrets.grafanaPassword,
      GF_SERVER_ROOT_URL: state.grafanaUrl,
      GF_PLUGINS_ALLOW_LOADING_UNSIGNED_PLUGINS: 'lihorhub-langfuse-datasource',
      GF_ANALYTICS_REPORTING_ENABLED: 'false',
      GF_ANALYTICS_CHECK_FOR_UPDATES: 'false',
      GF_ANALYTICS_CHECK_FOR_PLUGIN_UPDATES: 'false',
      GF_LOG_LEVEL: 'warn',
      GF_PLUGINS_PREINSTALL_DISABLED: 'true',
    });
    console.log('Prepared private credentials and digest-pinned service configuration.');
  } else {
    state = JSON.parse(readFileSync(stateFile, 'utf8'));
    const { prefix, images } = state;
    const name = (service) => `${prefix}-${service}`;
    const start = (service, memory, cpus, args = [], command = []) => {
      try {
        const existing = JSON.parse(podman('container', 'inspect', name(service)))[0];
        if (existing.Config.Labels['checkpoint.owner'] !== prefix) {
          throw new Error('ownership mismatch');
        }
        console.log(`${service} already exists; not replacing it.`);
        return;
      } catch (error) {
        if (!error.stderr) {
          throw error;
        }
      }
      podman(
        'run',
        '-d',
        '--name',
        name(service),
        '--label',
        `checkpoint.owner=${prefix}`,
        '--network',
        prefix,
        '--network-alias',
        service,
        '--memory',
        memory,
        '--cpus',
        cpus,
        '--env-file',
        join(root, service + '.env'),
        ...args,
        images[service],
        ...command
      );
      console.log(`Started ${service}.`);
    };
    const volume = (service) => {
      let existing;
      try {
        existing = JSON.parse(podman('volume', 'inspect', name(service)))[0];
      } catch {
        /* Create below. */
      }
      if (existing && existing.Labels?.['checkpoint.owner'] !== prefix) {
        throw new Error('volume ownership mismatch');
      }
      if (!existing) {
        podman('volume', 'create', '--label', `checkpoint.owner=${prefix}`, name(service));
      }
    };
    if (process.argv[2] === 'start') {
      let network;
      try {
        network = JSON.parse(podman('network', 'inspect', prefix))[0];
      } catch {
        /* Create below. */
      }
      if (network && network.labels?.['checkpoint.owner'] !== prefix) {
        throw new Error('network ownership mismatch');
      }
      if (!network) {
        podman('network', 'create', '--internal', '--label', `checkpoint.owner=${prefix}`, prefix);
      }
      for (const service of ['postgres', 'clickhouse', 'minio']) {
        volume(service);
      }
      start('postgres', '1g', '1', ['-v', `${name('postgres')}:/var/lib/postgresql/data`]);
      start(
        'redis',
        '512m',
        '1',
        ['--user', '0', '--entrypoint', 'redis-server', '-v', `${join(root, 'redis.conf')}:/etc/redis/redis.conf:ro,Z`],
        ['/etc/redis/redis.conf']
      );
      start('clickhouse', '4g', '2', [
        '--ulimit',
        'nofile=262144:262144',
        '-v',
        `${name('clickhouse')}:/var/lib/clickhouse`,
      ]);
      podman(
        'run',
        '--rm',
        '--network',
        prefix,
        '--user',
        '0',
        '--entrypoint',
        'sh',
        '-v',
        `${name('minio')}:/data`,
        images.postgres,
        '-c',
        'mkdir -p /data/langfuse && chown -R 65532:65532 /data'
      );
      start('minio', '512m', '1', ['-v', `${name('minio')}:/data`], ['server', '--address', ':9000', '/data']);
    } else if (process.argv[2] === 'applications') {
      let dependenciesReady = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        try {
          podman('exec', name('postgres'), 'pg_isready', '-U', 'postgres');
          const redisReply = podman('exec', name('redis'), 'redis-cli', 'ping');
          if (!/^(?:NOAUTH|PONG)/.test(redisReply)) {
            throw new Error('Redis not ready');
          }
          const responses = await Promise.all(
            ['clickhouse', 'minio'].map(async (service) => {
              const info = JSON.parse(podman('container', 'inspect', name(service)))[0];
              const address = info.NetworkSettings.Networks[prefix].IPAddress;
              const path = service === 'clickhouse' ? ':8123/ping' : ':9000/minio/health/live';
              return fetch('http://' + address + path, { signal: AbortSignal.timeout(2000) });
            })
          );
          if (responses.every((response) => response.ok)) {
            dependenciesReady = true;
            break;
          }
        } catch {
          /* Bounded local readiness only; no credential-bearing output. */
        }
        await new Promise((accept) => setTimeout(accept, 2000));
      }
      if (!dependenciesReady) {
        throw new Error('dependencies not ready');
      }
      const installation = join(root, 'installation');
      if (existsSync(installation)) {
        throw new Error('Use a fresh installation directory; do not overwrite a mounted plugin');
      }
      mkdirSync(installation, { mode: 0o700 });
      execFileSync('unzip', ['-q', 'artifacts/lihorhub-langfuse-datasource-0.2.1.zip', '-d', installation], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      volume('grafana');
      start('web', '3g', '2');
      start('worker', '3g', '2');
      start('grafana', '768m', '1', [
        '-v',
        `${join(installation, 'lihorhub-langfuse-datasource')}:/var/lib/grafana/plugins/lihorhub-langfuse-datasource:ro,Z`,
        '-v',
        `${name('grafana')}:/var/lib/grafana`,
      ]);
    } else if (process.argv[2] === 'relay-start') {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'relay', prefix], {
        detached: true,
        stdio: 'ignore',
      });
      child.unref();
      console.log('Started background loopback relay; confirm both health endpoints before verification.');
    } else if (process.argv[2] === 'relay') {
      // Podman internal networks intentionally omit NAT. A host-only TCP relay
      // reaches the private addresses without enabling service egress or changing
      // firewall/sysctl policy. It never inspects or logs HTTP bytes.
      if (process.argv[3] !== prefix) {
        throw new Error('relay ownership mismatch');
      }
      save(join(root, 'relay.pid'), String(process.pid));
      for (const service of ['web', 'grafana']) {
        const info = JSON.parse(podman('container', 'inspect', name(service)))[0];
        const host = info.NetworkSettings.Networks[prefix].IPAddress;
        const port = service === 'web' ? 18300 : 18301;
        createServer((socket) => {
          const upstream = createConnection({ host, port: 3000 });
          socket.on('error', () => upstream.destroy());
          upstream.on('error', () => socket.destroy());
          socket.on('close', () => upstream.destroy());
          upstream.on('close', () => socket.destroy());
          socket.pipe(upstream).pipe(socket);
        }).listen(port, '127.0.0.1');
      }
      console.log('Loopback-only TCP relays started; payload logging disabled.');
    } else if (process.argv[2] === 'wait') {
      let ready = false;
      for (let attempt = 0; attempt < 90; attempt++) {
        try {
          const responses = await Promise.all([
            fetch(state.langfuseUrl + '/api/public/health', { signal: AbortSignal.timeout(2000) }),
            fetch(state.grafanaUrl + '/api/health', { signal: AbortSignal.timeout(2000) }),
          ]);
          if (responses.every((response) => response.ok)) {
            ready = true;
            break;
          }
        } catch {
          /* Readiness is bounded and emits no response bodies. */
        }
        await new Promise((accept) => setTimeout(accept, 2000));
      }
      if (!ready) {
        throw new Error('readiness timeout');
      }
      console.log('Both real application health endpoints returned successful HTTP status.');
    } else if (process.argv[2] === 'status') {
      for (const service of Object.keys(images)) {
        try {
          const info = JSON.parse(podman('container', 'inspect', name(service)))[0];
          console.log(`${service}: ${info.State.Status}; exit=${info.State.ExitCode}; oom=${info.State.OOMKilled}`);
        } catch {
          console.log(`${service}: not created`);
        }
      }
    } else if (process.argv[2] === 'diagnose') {
      for (const service of ['web', 'worker', 'clickhouse', 'grafana']) {
        let text = '';
        try {
          text = podman('logs', '--tail', '40', name(service));
        } catch (error) {
          text = String(error.stdout ?? '') + String(error.stderr ?? '');
        }
        for (const secret of Object.values(state.secrets)) {
          text = text.split(secret).join('[redacted]');
        }
        text = text.replace(/(?:Basic|Bearer)\s+[A-Za-z0-9+/=._-]+/gi, '[redacted authentication]');
        // Only redacted diagnostics from our synthetic-only owned containers.
        console.log(service + ':\n' + text);
      }
    } else if (process.argv[2] === 'stop') {
      try {
        const pid = Number(readFileSync(join(root, 'relay.pid'), 'utf8'));
        const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
        if (command.includes('local-real-stack.mjs') && command.includes(prefix)) {
          process.kill(pid, 'SIGTERM');
        }
      } catch {
        /* Relay already stopped. */
      }
      for (const service of Object.keys(images)) {
        try {
          const info = JSON.parse(podman('container', 'inspect', name(service)))[0];
          if (info.Config.Labels['checkpoint.owner'] !== prefix) {
            throw new Error('ownership mismatch');
          }
          podman('stop', '--time', '20', name(service));
        } catch (error) {
          if (!error.stderr) {
            throw error;
          }
        }
      }
      console.log('Stopped owned containers; private credentials and volumes retained for assessment.');
    } else if (process.argv[2] === 'destroy') {
      if (process.env.LANGFUSE_CHECKPOINT_DESTROY !== '1') {
        throw new Error('explicit destroy opt-in required');
      }
      for (const service of Object.keys(images)) {
        let info;
        try {
          info = JSON.parse(podman('container', 'inspect', name(service)))[0];
        } catch {
          continue;
        }
        if (info.Config.Labels['checkpoint.owner'] !== prefix || info.State.Running) {
          throw new Error('stop owned containers before destroy');
        }
        podman('rm', name(service));
      }
      for (const service of ['postgres', 'clickhouse', 'minio', 'grafana']) {
        const info = JSON.parse(podman('volume', 'inspect', name(service)))[0];
        if (info.Labels?.['checkpoint.owner'] !== prefix) {
          throw new Error('volume ownership mismatch');
        }
        podman('volume', 'rm', name(service));
      }
      const network = JSON.parse(podman('network', 'inspect', prefix))[0];
      if (network.labels?.['checkpoint.owner'] !== prefix) {
        throw new Error('network ownership mismatch');
      }
      podman('network', 'rm', prefix);
      console.log(
        'Removed only owned stopped containers, labelled volumes and network. Private evidence/configuration retained.'
      );
    } else {
      throw new Error('unknown action');
    }
  }
} catch (error) {
  console.error('Local checkpoint action failed.');
  let diagnostic = String(error.stderr ?? '');
  for (const secret of Object.values(state?.secrets ?? {})) {
    diagnostic = diagnostic.split(secret).join('[redacted]');
  }
  if (diagnostic) {
    console.error(diagnostic);
  }
  process.exitCode = 1;
}
