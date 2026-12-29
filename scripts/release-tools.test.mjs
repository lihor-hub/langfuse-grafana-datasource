import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, mkdir, readFile, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packagePlugin } from './package-plugin.mjs';
import { assertSecretSafe } from './secret-scan.mjs';

test('both plugin icons use the unmodified official Langfuse color mark', async () => {
  const manifest = JSON.parse(await readFile('src/plugin.json', 'utf8'));
  assert.deepEqual(manifest.info.logos, { small: 'img/logo.svg', large: 'img/logo.svg' });
  // Official asset: https://langfuse.com/brand-assets/icon/color/langfuse-icon.svg
  // Pin its bytes so accidental edits or scaffold-logo replacements are caught offline.
  const logo = await readFile('src/img/logo.svg');
  assert.equal(
    createHash('sha256').update(logo).digest('hex'),
    'daeef880d58644fab4fd9ba5d292086c6d69756a39cff94d510f8ddc35312bf3'
  );
});

test('secret scanning rejects credentials but accepts environment provisioning', () => {
  assert.doesNotThrow(() => assertSecretSafe('const settings = { basicAuthPassword: props.secret };', 'module.js'));
  assert.doesNotThrow(() => assertSecretSafe('const settings = { basicAuthPassword: "" };', 'module.js'));
  assert.throws(() => assertSecretSafe('sk-' + 'lf-' + 'a'.repeat(20), 'fixture'));
  assert.throws(() => assertSecretSafe('secureJsonData:\n  basicAuthPassword: unsafe-value', 'fixture'));
  assert.throws(() => assertSecretSafe('"secureJsonData":{"basicAuthPassword":"unsafe"}', 'fixture'));
  assert.doesNotThrow(() =>
    assertSecretSafe('secureJsonData:\n  basicAuthPassword: ${LANGFUSE_SECRET_KEY}', 'fixture')
  );
});

test('unsigned archives are reproducible and reject uncompiled or credential-bearing files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'langfuse-package-'));
  try {
    const dist = join(root, 'dist');
    await mkdir(dist);
    await writeFile(
      join(dist, 'plugin.json'),
      JSON.stringify({
        id: 'lihorhub-langfuse-datasource',
        type: 'datasource',
        metrics: true,
        logs: true,
        info: { version: '0.1.1', logos: {}, screenshots: [] },
        dependencies: { grafanaDependency: '>=13.1.0' },
      })
    );
    for (const file of ['module.js', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
      await writeFile(join(dist, file), 'synthetic');
    }
    const first = await packagePlugin(dist, join(root, 'first'), '0.1.1');
    const second = await packagePlugin(dist, join(root, 'second'), '0.1.1');
    assert.deepEqual(await readFile(first), await readFile(second));
    assert.match(await readFile(first + '.sha256', 'utf8'), /^[a-f0-9]{64}  lihorhub-langfuse-datasource-0.1.1.zip\n$/);
    await writeFile(join(dist, 'secret.ts'), 'uncompiled');
    await assert.rejects(packagePlugin(dist, join(root, 'third'), '0.1.1'), /unapproved/);
    await rm(join(dist, 'secret.ts'));
    await writeFile(join(dist, 'fixture.json'), '"basicAuthPassword":"unsafe"');
    await assert.rejects(packagePlugin(dist, join(root, 'fourth'), '0.1.1'), /credential/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('independent input trees normalize creation order, permissions and timestamps with verified ZIP members/checksums', async () => {
  const root = await mkdtemp(join(tmpdir(), 'langfuse-independent-archives-'));
  const id = 'lihorhub-langfuse-datasource';
  const version = '0.2.3';
  const files = {
    'plugin.json': JSON.stringify({
      id,
      type: 'datasource',
      metrics: true,
      logs: true,
      info: { version, logos: { small: 'img/logo.svg' }, screenshots: [] },
      dependencies: { grafanaDependency: '>=13.1.0' },
      includes: [{ type: 'dashboard', path: 'dashboards/synthetic.json' }],
    }),
    'module.js': '/* compiled synthetic module */',
    'README.md': 'Synthetic documentation',
    'CHANGELOG.md': 'Synthetic changelog',
    LICENSE: 'Synthetic license fixture, not a license assertion',
    'img/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
    'dashboards/synthetic.json': '{"title":"Synthetic"}',
  };
  try {
    const archives = [];
    for (const [index, entries] of [Object.entries(files), Object.entries(files).reverse()].entries()) {
      const input = join(root, `input-${index}`);
      for (const [file, text] of entries) {
        const path = join(input, file);
        await mkdir(join(path, '..'), { recursive: true });
        await writeFile(path, text);
        await chmod(path, index === 0 ? 0o600 : 0o755);
        const time = new Date(index === 0 ? '2001-01-01T00:00:00Z' : '2025-06-01T12:34:56Z');
        await utimes(path, time, time);
      }
      archives.push(await packagePlugin(input, join(root, `output-${index}`), version));
    }
    assert.deepEqual(await readFile(archives[0]), await readFile(archives[1]));
    const members = Object.keys(files)
      .sort()
      .map((file) => `${id}/${file}`);
    for (const archive of archives) {
      assert.deepEqual(execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split('\n'), members);
      for (const [file, text] of Object.entries(files)) {
        assert.equal(execFileSync('unzip', ['-p', archive, `${id}/${file}`], { encoding: 'utf8' }), text);
      }
      for (const algorithm of ['sha1', 'sha256']) {
        const digest = createHash(algorithm)
          .update(await readFile(archive))
          .digest('hex');
        assert.equal(await readFile(`${archive}.${algorithm}`, 'utf8'), `${digest}  ${id}-${version}.zip\n`);
      }
    }
    // Referenced assets, source-tree links and stale versions must fail before packaging.
    await rm(join(root, 'input-0/img/logo.svg'));
    await assert.rejects(packagePlugin(join(root, 'input-0'), join(root, 'missing'), version), /missing archive asset/);
    await symlink(join(root, 'input-1/img/logo.svg'), join(root, 'input-0/img/logo.svg'));
    await assert.rejects(packagePlugin(join(root, 'input-0'), join(root, 'linked'), version), /symlink not allowed/);
    await assert.rejects(packagePlugin(join(root, 'input-1'), join(root, 'version'), `${version}-mismatch`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('ordinary CI and unsigned release automation never receive signing credentials', async () => {
  const ci = await readFile('.github/workflows/ci.yml', 'utf8');
  assert(!/GRAFANA_ACCESS_POLICY_TOKEN|npm run sign/.test(ci));
  const release = await readFile('.github/workflows/release.yml', 'utf8');
  assert.match(release, /npm run package/);
  assert.match(release, /artifacts/);
  assert(!/secrets\.|policy_token|npm run sign/.test(release));
});
