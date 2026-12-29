import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkFile, extractLinks, headingAnchors } from './check-links.mjs';

test('extracts Markdown, reference, autolink, image and HTML targets but not code or comments', () => {
  const source = [
    '[inline](https://example.invalid/?a=1&b=2) ![image](i.png) <https://example.invalid/auto>',
    '[reference][ref] <a class="x" href="/html?a=1&amp;b=2">html</a> `[code](no-code)`',
    '',
    '```md',
    '[fenced](no-fence)',
    '```',
    '',
    '<!-- [comment](no-comment) <a href="no-html-comment">x</a> -->',
    '',
    '<img alt="x" src="block.png">',
    '',
    '[ref]: ./guide.md',
  ].join('\n');
  assert.deepEqual(extractLinks(source).sort(), [
    './guide.md',
    '/html?a=1&b=2',
    'block.png',
    'https://example.invalid/?a=1&b=2',
    'https://example.invalid/auto',
    'i.png',
  ]);
});

test('derives GitHub-style anchors for punctuation, code and repeated headings', () => {
  assert.deepEqual(
    [...headingAnchors('# Gate 1: `npm` & scope\n\n## Added\n\n## Added\n')],
    ['gate-1-npm--scope', 'added', 'added-1']
  );
});

test('reports dead HTTP, file and heading links and accepts live ones', async (t) => {
  const server = createServer((request, response) => {
    response.statusCode = request.url === '/ok' ? 200 : 404;
    response.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const directory = await mkdtemp(join(tmpdir(), 'check-links-'));
  t.after(async () => {
    server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const file = join(directory, 'page.md');
  await writeFile(join(directory, 'other.md'), 'ok');
  await writeFile(
    file,
    `# Title\n\n[a](${origin}/ok) [b](${origin}/gone) [c](other.md) [d](missing.md) [e](#title) [f](#nope)\n`
  );
  const { total, dead } = await checkFile(file);
  assert.equal(total, 6);
  assert.deepEqual(dead.map(({ link }) => link).sort(), ['#nope', `${origin}/gone`, 'missing.md']);
});
