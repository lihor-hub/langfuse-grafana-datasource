import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, readdir, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import semver from 'semver';

const require = createRequire(import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
const consumer = (name) => createRequire(require.resolve(name));
const globConsumers = [
  ['bundler', require],
  ...['@jest/reporters', 'jest-config', 'jest-runtime', 'test-exclude'].map((name) => [name, consumer(name)]),
];

// This is a gate for reviewed fixes, NOT a live npm audit or a claim of zero
// advisories. Keep separate full/omit-dev audits and residual host-router triage.
test('every installed instance retains the reviewed advisory fixes and supported Node engine', () => {
  const fixed = {
    glob: '>=14.0.6',
    i18next: '>=26.3.4',
    katex: '>=0.18.2',
    'cross-spawn': '>=7.1.1',
    dompurify: '>=3.5.0',
    domutils: '>=4.1.0',
    papaparse: '>=5.7.1',
    parse5: '>=8.1.1',
    'websocket-driver': '>=0.8.3',
  };
  for (const [path, pkg] of Object.entries(lock.packages)) {
    const name = path.split('node_modules/').at(-1);
    if (fixed[name]) {
      assert(semver.satisfies(pkg.version, fixed[name]), `${path}@${pkg.version} needs advisory review`);
    }
    // minimatch 3 is a different API family, outside this advisory's >=7 range.
    if (name === 'minimatch' && semver.gte(pkg.version, '7.0.0')) {
      assert(semver.gte(pkg.version, '11.0.9'), `${path}@${pkg.version} needs advisory review`);
    }
    if (fixed[name] || name === 'minimatch') {
      assert(semver.satisfies(process.versions.node, pkg.engines?.node ?? '*'), `${path}: Node compatibility`);
    }
  }
  assert.equal(lock.packages[''].engines.node, '>=24.15.0 <25');
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(manifest.overrides['get-uri']['basic-ftp'], '6.2.6');
});

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dependency-security-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    'src/module.ts',
    'src/plugin.json',
    'src/nested/file.js',
    'src/nested/skip.ts',
    '.hidden/keep.ts',
    'test/example.test.ts',
    'node_modules/fake/index.js',
  ]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), '{}');
  }
  return cwd;
}

for (const [name, caller] of globConsumers) {
  test(`${name}: named glob Promise/sync APIs retain brace, ignore, absolute, and dot semantics`, async (t) => {
    const cwd = fixture(t);
    const { glob } = caller('glob');
    const options = { cwd, nodir: true, dot: true, posix: true, ignore: ['node_modules/**', '**/skip.ts'] };
    const expected = ['.hidden/keep.ts', 'src/module.ts', 'src/nested/file.js', 'test/example.test.ts'];
    assert.deepEqual((await glob('**/*.{js,ts}', options)).sort(), expected);
    assert.deepEqual(glob.sync('**/*.{js,ts}', options).sort(), expected);
    assert.deepEqual(await glob('src/**/plugin.json', { cwd, absolute: true }), [join(cwd, 'src/plugin.json')]);
  });

  test(`${name}: an aborted walk does not start background recursive directory reads`, { timeout: 3000 }, async (t) => {
    const cwd = fixture(t);
    const { glob } = caller('glob');
    const controller = new AbortController();
    let reads = 0;
    const fs = {
      readdir(path, options, callback) {
        reads++;
        controller.abort(new Error('synthetic-cancel'));
        // Let the already-started read finish, exposing any post-abort recursion.
        readdir(path, options, callback);
      },
    };
    await assert.rejects(glob('**/*', { cwd, fs, signal: controller.signal }), /synthetic-cancel/);
    const atReject = reads;
    await delay(50);
    assert.equal(reads, atReject, 'no further traversal after rejection');
    assert.equal(reads, 1, 'only the initial directory may be read');
  });
}

test('test-exclude keeps instrumentation and negated-exclude semantics with its scoped glob/minimatch', async (t) => {
  const cwd = fixture(t);
  const TestExclude = require('test-exclude');
  const exclude = new TestExclude({
    cwd,
    include: ['src/**', '.hidden/**'],
    exclude: ['src/nested/**', '!src/nested/file.js'],
    extension: ['.js', '.ts'],
  });
  const expected = ['.hidden/keep.ts', 'src/module.ts', 'src/nested/file.js'];
  assert.deepEqual(exclude.globSync().sort(), expected);
  assert.deepEqual((await exclude.glob()).sort(), expected);
  assert.equal(exclude.shouldInstrument(join(cwd, 'src/module.ts')), true);
  assert.equal(exclude.shouldInstrument(join(cwd, 'src/nested/skip.ts')), false);
  assert.equal(exclude.shouldInstrument(resolve(cwd, '../outside.ts')), false);
  const { minimatch } = consumer('test-exclude')('minimatch');
  assert.equal(minimatch('src/.hidden/a.ts', '**/*.{js,ts}', { dot: true }), true);
  assert.equal(minimatch('src/a.js', '**/*.ts', { dot: true }), false);
});

test('KaTeX ignores inherited trust and preserves the actual Markdown math consumer API', async () => {
  const mathRequire = consumer('micromark-extension-math');
  const katex = mathRequire('katex');
  const inherited = Object.create({ trust: true });
  const output = katex.renderToString('\\href{https://example.invalid/synthetic}{x}', inherited);
  assert(!output.includes('href='), 'inherited trust must not enable links');
  assert(katex.renderToString('x^2', { displayMode: false }).includes('<math'));
  const { micromark } = await import(pathToFileURL(require.resolve('micromark')));
  const { math, mathHtml } = await import(pathToFileURL(require.resolve('micromark-extension-math')));
  const html = micromark('Inline $x^2$.\n\n$$\nx + 1\n$$\n', { extensions: [math()], htmlExtensions: [mathHtml()] });
  assert(html.includes('math-inline'));
  assert(html.includes('math-display'));
  assert(html.includes('<math'));
});

test('pseudo postprocessor works with the same fixed i18next instance family Grafana already uses', async () => {
  const pseudoRequire = consumer('i18next-pseudo');
  const grafanaRequire = consumer('@grafana/i18n');
  assert.equal(pseudoRequire.resolve('i18next'), grafanaRequire.resolve('i18next'));
  const i18next = pseudoRequire('i18next').createInstance();
  const Pseudo = require('i18next-pseudo');
  const pseudo = new Pseudo({ languageToPseudo: 'pseudo', enabled: true, wrapped: true });
  await i18next.use(pseudo).init({
    lng: 'pseudo',
    fallbackLng: 'en-US',
    postProcess: ['pseudo'],
    resources: { pseudo: { translation: { greeting: 'Hello world' } } },
  });
  const translated = i18next.t('greeting');
  assert.notEqual(translated, 'Hello world');
  assert(translated.startsWith('[') && translated.endsWith(']'));
  pseudo.configurePseudo({ enabled: false });
  assert.equal(i18next.t('greeting'), 'Hello world');
});

test('jsdom parses and serializes documents, templates and surrogate pairs with the fixed parse5', () => {
  const { JSDOM } = consumer('jest-environment-jsdom')('jsdom');
  const { document } = new JSDOM(
    '<!doctype html><p title="a&quot;b">\u{1F600} &amp; ok</p><template><b>t</b></template>'
  ).window;
  assert.equal(document.querySelector('p').textContent, '\u{1F600} & ok');
  assert.equal(document.querySelector('p').outerHTML, '<p title="a&quot;b">\u{1F600} &amp; ok</p>');
  assert.equal(document.querySelector('template').content.querySelector('b').textContent, 't');
  document.body.innerHTML = '<table><tr><td>1</table>';
  assert.equal(document.body.innerHTML, '<table><tbody><tr><td>1</td></tr></tbody></table>');
});
