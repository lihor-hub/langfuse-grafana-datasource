import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, symlink, writeFile, rm, chmod, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { parseProposal, canonical, gitBlob, collectChanges, readData, LIMITS } from './updater-proposal.mjs';
import { unpackProposal, receiveProposal } from './updater-artifact.mjs';
import { publishProposal, UPDATE_BRANCH } from './updater-publish.mjs';
import { verifyPackage, registryPackage, generationEnvironment, generate } from './updater-generate.mjs';
import { githubApi } from './updater-transport.mjs';

const base = 'a'.repeat(40);
const before = gitBlob(Buffer.from('old\n'));
const expected = { repository: 'example/plugin', base, run: '123' };
const tool = {
  version: '10.0.0',
  tarball: 'https://registry.npmjs.org/@grafana/create-plugin/-/create-plugin-10.0.0.tgz',
  integrity: `sha512-${Buffer.alloc(64).toString('base64')}`,
};
const change = {
  path: '.config/jest.config.js',
  mode: '100644',
  before,
  content: Buffer.from('new\n').toString('base64'),
};
const proposal = (changes = [change]) => ({ schema: 1, ...expected, tool, changes });
const registry = async () => tool;

function zip(text, { name = 'proposal.json', mode = 0o100644, method = 8, claimedSize, crc, flags = 0 } = {}) {
  const data = Buffer.from(text);
  const payload = method === 8 ? deflateRawSync(data) : data;
  const filename = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(crc ?? crc32(data), 14);
  local.writeUInt32LE(payload.length, 18);
  local.writeUInt32LE(claimedSize ?? data.length, 22);
  local.writeUInt16LE(filename.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(0x0314, 4);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(crc ?? crc32(data), 16);
  central.writeUInt32LE(payload.length, 20);
  central.writeUInt32LE(claimedSize ?? data.length, 24);
  central.writeUInt16LE(filename.length, 28);
  central.writeUInt32LE((mode * 65536) >>> 0, 38);
  const descriptor = Buffer.alloc(flags & 8 ? 16 : 0);
  if (descriptor.length) {
    descriptor.writeUInt32LE(0x08074b50);
    descriptor.writeUInt32LE(crc ?? crc32(data), 4);
    descriptor.writeUInt32LE(payload.length, 8);
    descriptor.writeUInt32LE(claimedSize ?? data.length, 12);
  }
  const directory = Buffer.concat([central, filename]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(local.length + filename.length + payload.length + descriptor.length, 16);
  return Buffer.concat([local, filename, payload, descriptor, directory, end]);
}

function fakeApi({ pending = false, branch = false, stale = false, race = false, graphError = false } = {}) {
  const writes = [];
  const calls = [];
  let head = branch ? 'b'.repeat(40) : null;
  let mainReads = 0;
  const api = async (method, path, body) => {
    calls.push([method, path, body]);
    if (method !== 'GET') {
      writes.push([method, path, body]);
    }
    if (path.endsWith('/branches/main')) {
      return { commit: { sha: stale || (++mainReads > 1 && race) ? 'c'.repeat(40) : base } };
    }
    if (path.endsWith(`/git/commits/${base}`)) {
      return { tree: { sha: 'd'.repeat(40) } };
    }
    if (path.includes('/git/trees/')) {
      return {
        truncated: false,
        tree: [
          { path: '.config', type: 'tree', mode: '040000' },
          { path: change.path, mode: '100644', type: 'blob', sha: before },
        ],
      };
    }
    if (path.includes('/pulls?')) {
      return pending
        ? [{ head: { ref: UPDATE_BRANCH, sha: head, repo: { full_name: expected.repository } }, base: { ref: 'main' } }]
        : [];
    }
    if (path.includes('/git/ref/heads/')) {
      return head ? { object: { sha: head } } : null;
    }
    if (path.endsWith('/git/refs')) {
      assert.equal(body.sha, base);
      head = base;
      return { object: { sha: base } };
    }
    if (path === '/graphql') {
      assert.equal(body.variables.input.expectedHeadOid, base);
      if (graphError) {
        return { errors: [{ message: 'secret-upstream-response' }] };
      }
      head = 'e'.repeat(40);
      return { data: { createCommitOnBranch: { commit: { oid: head } } } };
    }
    if (path.endsWith('/pulls') && method === 'POST') {
      return { number: 42 };
    }
    throw new Error('unexpected fake request');
  };
  return { api, writes, calls };
}

test('expected update is submitted as data to exactly one draft PR, never executed', async () => {
  const f = fakeApi();
  assert.deepEqual(await publishProposal(canonical(proposal()), expected, f.api, registry), { status: 'created' });
  assert.equal(f.writes.length, 3);
  const commit = f.writes.find(([, path]) => path === '/graphql')[2].variables.input;
  assert.deepEqual(commit.fileChanges.additions, [{ path: change.path, contents: change.content }]);
  assert.equal(commit.branch.repositoryNameWithOwner, expected.repository);
  assert.equal(commit.branch.branchName, UPDATE_BRANCH);
  const pr = f.writes.at(-1)[2];
  assert.equal(pr.draft, true);
  assert.equal(pr.base, 'main');
  assert.equal(pr.head, UPDATE_BRANCH);
  assert.match(pr.body, /Human review/);
  assert.match(pr.body, new RegExp(base));
});

test('no-op and an existing pending PR perform zero writes', async () => {
  for (const [p, opts, status] of [
    [proposal([]), {}, 'noop'],
    [proposal(), { pending: true, branch: true }, 'pending'],
  ]) {
    const f = fakeApi(opts);
    assert.deepEqual(await publishProposal(canonical(p), expected, f.api, registry), { status });
    assert.equal(f.writes.length, 0);
  }
});

for (const path of [
  '../escape',
  '/tmp/escape',
  '.git/config',
  '.github/actions/pwn/action.yml',
  '.github/workflows/cp-update.yml',
  '.github/workflows/cp-generate.yml',
  'scripts/updater-publish.mjs',
  'src/module.ts',
  '.config/new-script.js',
  '.config/x\n.js',
  '.config\\jest.config.js',
]) {
  test('rejects out-of-policy path without writes', async () => {
    const f = fakeApi();
    await assert.rejects(publishProposal(canonical(proposal([{ ...change, path }])), expected, f.api, registry));
    assert.equal(f.writes.length, 0);
  });
}
for (const mutate of [
  (p) => {
    p.base = 'b'.repeat(40);
  },
  (p) => {
    p.run = '999';
  },
  (p) => {
    p.repository = 'attacker/repo';
  },
  (p) => {
    p.changes[0].mode = '100755';
  },
  (p) => {
    p.changes[0].mode = '120000';
  },
  (p) => {
    p.changes[0].mode = '160000';
  },
  (p) => {
    p.changes[0].content = 'not-base64';
  },
  (p) => {
    p.changes[0].extra = true;
  },
  (p) => {
    p.changes.push({ ...p.changes[0] });
  },
  (p) => {
    p.tool.tarball = 'https://attacker.invalid/package.tgz';
  },
  (p) => {
    p.changes[0].content = Buffer.alloc(LIMITS.file + 1).toString('base64');
  },
  (p) => {
    p.changes = Array(LIMITS.files + 1).fill(change);
  },
]) {
  test('malformed, spoofed or oversized proposal fails closed before mutations', async () => {
    const p = structuredClone(proposal());
    mutate(p);
    const f = fakeApi();
    await assert.rejects(publishProposal(canonical(p), expected, f.api, registry));
    assert.equal(f.writes.length, 0);
  });
}
test('rejects noncanonical, duplicate-key, invalid JSON and mismatched original blob IDs', async () => {
  for (const text of [
    '{',
    '{"schema":1,"schema":2}',
    JSON.stringify(proposal(), null, 2),
    canonical(proposal()).slice(0, -1),
  ]) {
    assert.throws(() => parseProposal(Buffer.from(text), expected));
  }
  const f = fakeApi();
  await assert.rejects(
    publishProposal(canonical(proposal([{ ...change, before: 'f'.repeat(40) }])), expected, f.api, registry)
  );
  assert.equal(f.writes.length, 0);
});
for (const options of [{ stale: true }, { branch: true }, { race: true }, { graphError: true }]) {
  test('base/branch/commit race cannot overwrite existing work or create a PR', async () => {
    const f = fakeApi(options);
    await assert.rejects(
      publishProposal(canonical(proposal()), expected, f.api, registry),
      (e) => !e.message.includes('secret-upstream-response')
    );
    assert(!f.writes.some(([, path]) => path.endsWith('/pulls')));
    assert(!f.writes.some(([, , body]) => body?.force));
  });
}
test('arbitrary transport errors and artifact contents are never included in thrown diagnostics', async () => {
  await assert.rejects(
    publishProposal(
      canonical(proposal()),
      expected,
      async () => {
        throw new Error('synthetic-token-do-not-print');
      },
      registry
    ),
    (e) => !String(e).includes('synthetic-token-do-not-print')
  );
});

test('raw ZIP transport reads one regular bounded JSON member without extracting paths', () => {
  for (const method of [0, 8]) {
    for (const flags of [0, 8, 0x808]) {
      assert.deepEqual(unpackProposal(zip(canonical(proposal()), { method, flags })), canonical(proposal()));
    }
  }
  for (const opts of [
    { name: '../proposal.json' },
    { name: '.git/config' },
    { mode: 0o120777 },
    { mode: 0o100755 },
    { mode: 0o040755 },
    { method: 9 },
    { flags: 1 },
    { claimedSize: LIMITS.json + 1 },
    { crc: 1 },
  ]) {
    assert.throws(() => unpackProposal(zip(canonical(proposal()), opts)));
  }
  const bomb = zip(Buffer.alloc(LIMITS.json + 1));
  assert.throws(() => unpackProposal(bomb));
  const multiple = zip('x');
  multiple.writeUInt16LE(2, multiple.length - 14);
  assert.throws(() => unpackProposal(multiple));
  const mismatched = zip('x');
  mismatched[30] = 'X'.charCodeAt(0);
  assert.throws(() => unpackProposal(mismatched));
});

test('artifact selection binds run, main SHA, workflow and fixed name; no generator expressions select paths', async () => {
  const bytes = zip(canonical(proposal()));
  const api = async (_, path) =>
    path.includes('/artifacts?')
      ? {
          total_count: 1,
          artifacts: [
            {
              id: 1,
              name: 'create-plugin-proposal',
              expired: false,
              size_in_bytes: bytes.length,
              digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
              workflow_run: { id: 123, head_sha: base },
            },
          ],
        }
      : { head_sha: base, head_branch: 'main', path: '.github/workflows/cp-update.yml', event: 'schedule' };
  assert.deepEqual(await receiveProposal(expected, api, async () => bytes), canonical(proposal()));
  await assert.rejects(receiveProposal(expected, api, async () => Buffer.from('tampered artifact')));
  await assert.rejects(
    receiveProposal(
      expected,
      async () => ({ head_sha: 'b'.repeat(40) }),
      async () => bytes
    )
  );
  await assert.rejects(
    receiveProposal(
      expected,
      async (_, path) => (path.includes('/artifacts?') ? { total_count: 1000 } : await api(_, path)),
      async () => bytes
    )
  );
});

test('filesystem input rejects symlinks, executable modes, unsafe directories and oversized files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'updater-test-'));
  try {
    await mkdir(join(root, '.config'));
    await writeFile(join(root, change.path), 'new\n');
    const snapshot = [{ path: change.path, sha: before, mode: '100644' }];
    assert.deepEqual(await collectChanges(root, [change.path], snapshot), [change]);
    await chmod(join(root, change.path), 0o755);
    await assert.rejects(collectChanges(root, [change.path], snapshot));
    await rm(join(root, change.path));
    await symlink('/tmp', join(root, change.path));
    await assert.rejects(collectChanges(root, [change.path], snapshot));
    await writeFile(join(root, 'data'), canonical(proposal()));
    await symlink(join(root, 'data'), join(root, 'link'));
    await assert.rejects(readData(join(root, 'link')));
    await rm(join(root, '.config'), { recursive: true });
    await symlink('/tmp', join(root, '.config'));
    await assert.rejects(collectChanges(root, [change.path], snapshot));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('exact package integrity is verified, registry URL/version spoofing is rejected', () => {
  const bytes = Buffer.from('synthetic tarball');
  const info = { ...tool, integrity: `sha512-${createHash('sha512').update(bytes).digest('base64')}` };
  assert.doesNotThrow(() => verifyPackage(bytes, info));
  assert.throws(() => verifyPackage(Buffer.from('changed'), info));
  assert.throws(() => registryPackage({ name: 'attacker/package', version: tool.version, dist: tool }));
});

test('script-like generated content remains inert API data', async () => {
  const root = await mkdtemp(join(tmpdir(), 'updater-inert-'));
  const marker = join(root, 'must-not-exist');
  try {
    const payload = `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed');\n`;
    const inert = { ...change, content: Buffer.from(payload).toString('base64') };
    const f = fakeApi();
    await publishProposal(canonical(proposal([inert])), expected, f.api, registry);
    assert.equal(f.writes[1][2].variables.input.fileChanges.additions[0].contents, inert.content);
    await assert.rejects(stat(marker), { code: 'ENOENT' });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('safe additions/deletions remain explicit draft data', async () => {
  const f = fakeApi();
  const added = {
    path: '.config/README.md',
    mode: '100644',
    before: null,
    content: Buffer.from('Review this configuration.\n').toString('base64'),
  };
  await publishProposal(canonical(proposal([{ ...change, content: null }, added])), expected, f.api, registry);
  assert.deepEqual(f.writes[1][2].variables.input.fileChanges.deletions, [{ path: change.path }]);
  assert.match(f.writes[2][2].body, /configuration code still needs review/);
  assert.equal(f.writes[2][2].draft, true);
});

test('registry mismatches, truncated trees, unsafe original modes, duplicate PRs and moved heads fail closed', async () => {
  for (const variant of ['registry', 'truncated', 'mode', 'parent', 'duplicate', 'head']) {
    const f = fakeApi();
    let refReads = 0;
    const api = async (method, path, body) => {
      const result = await f.api(method, path, body);
      if (path.includes('/git/trees/')) {
        if (variant === 'truncated') {
          result.truncated = true;
        }
        if (variant === 'mode') {
          result.tree[1].mode = '120000';
        }
        if (variant === 'parent') {
          result.tree[0] = { path: '.config', type: 'blob', mode: '120000' };
        }
      }
      if (variant === 'duplicate' && path.includes('/pulls?')) {
        return [{}, {}];
      }
      if (variant === 'head' && path.includes('/git/ref/heads/') && ++refReads > 1) {
        return { object: { sha: 'f'.repeat(40) } };
      }
      return result;
    };
    await assert.rejects(
      publishProposal(
        canonical(proposal()),
        expected,
        api,
        variant === 'registry' ? async () => ({ ...tool, integrity: 'different' }) : registry
      )
    );
    assert(!f.writes.some(([, path]) => path.endsWith('/pulls')));
  }
});

test('invalid JSON files, null bytes, malformed UTF-8, redundant changes and aggregate byte overflows are rejected', () => {
  const contents = [
    ['.cprc.json', Buffer.from('{')],
    ['.cprc.json', Buffer.from([123, 34, 120, 34, 58, 34, 255, 34, 125])],
    [change.path, Buffer.from('bad\0data')],
    [change.path, Buffer.from('// hidden\u001bcontrol')],
  ];
  for (const [path, bytes] of contents) {
    assert.throws(() =>
      parseProposal(canonical(proposal([{ ...change, path, content: bytes.toString('base64') }])), expected)
    );
  }
  assert.throws(() =>
    parseProposal(canonical(proposal([{ ...change, content: Buffer.from('old\n').toString('base64') }])), expected)
  );
  assert.throws(() => parseProposal(Buffer.alloc(LIMITS.json + 1), expected));
  const big = Buffer.alloc(1100 * 1024, 'x').toString('base64');
  assert.throws(() =>
    parseProposal(
      canonical(
        proposal([
          { ...change, content: big },
          { ...change, path: '.config/webpack/webpack.config.ts', content: big },
        ])
      ),
      expected
    )
  );
});

test('package/lock proposals require valid JSON and unchanged base scripts', async () => {
  const original = Buffer.from(
    JSON.stringify({ name: 'example', scripts: { build: 'trusted command' }, devDependencies: { example: '1.0.0' } })
  );
  const originalSha = gitBlob(original);
  for (const alteredScripts of [false, true]) {
    const f = fakeApi();
    const pkg = JSON.parse(original);
    pkg.devDependencies.example = '2.0.0';
    if (alteredScripts) {
      pkg.scripts.postinstall = 'unapproved script';
    }
    const api = async (method, path, body) => {
      if (path.endsWith(`/git/blobs/${originalSha}`)) {
        return { encoding: 'base64', content: original.toString('base64') };
      }
      const result = await f.api(method, path, body);
      if (path.includes('/git/trees/')) {
        result.tree.push({ path: 'package.json', mode: '100644', type: 'blob', sha: originalSha });
      }
      return result;
    };
    const bytes = canonical(
      proposal([
        {
          path: 'package.json',
          mode: '100644',
          before: originalSha,
          content: Buffer.from(JSON.stringify(pkg)).toString('base64'),
        },
      ])
    );
    if (alteredScripts) {
      await assert.rejects(publishProposal(bytes, expected, api, registry));
      assert.equal(f.writes.length, 0);
    } else {
      await publishProposal(bytes, expected, api, registry);
      assert.equal(f.writes.length, 3);
      assert.match(f.writes.at(-1)[2].body, /review: package.json/);
    }
  }
});

test('workflow proposals permit immutable pin edits only, not new authority before review', async () => {
  const original = Buffer.from(
    `on: pull_request\npermissions: {contents: read}\njobs:\n  build:\n    steps:\n      - uses: actions/checkout@${'1'.repeat(40)} # v1\n      - run: echo safe\n`
  );
  const originalSha = gitBlob(original);
  const pinUpdate = original.toString().replace('1'.repeat(40), '2'.repeat(40)).replace('# v1', '# v2');
  for (const [text, allowed] of [
    [pinUpdate, true],
    [pinUpdate.replace('echo safe', 'echo unsafe'), false],
    [pinUpdate.replace('contents: read', 'contents: write'), false],
    [pinUpdate + 'env: {TOKEN: "${{ secrets.GH_PAT_TOKEN }}"}\n', false],
    [pinUpdate.replace('actions/checkout@', 'attacker/action@'), false],
    [pinUpdate.replace('2'.repeat(40), 'v2'), false],
  ]) {
    const f = fakeApi();
    const api = async (method, path, body) => {
      if (path.endsWith(`/git/blobs/${originalSha}`)) {
        return { encoding: 'base64', content: original.toString('base64') };
      }
      const result = await f.api(method, path, body);
      if (path.includes('/git/trees/')) {
        result.tree.push({ path: '.github/workflows/ci.yml', mode: '100644', type: 'blob', sha: originalSha });
      }
      return result;
    };
    const bytes = canonical(
      proposal([
        {
          path: '.github/workflows/ci.yml',
          mode: '100644',
          before: originalSha,
          content: Buffer.from(text).toString('base64'),
        },
      ])
    );
    if (allowed) {
      await publishProposal(bytes, expected, api, registry);
      assert.equal(f.writes.at(-1)[2].draft, true);
      assert.match(f.writes.at(-1)[2].body, /review: .github\/workflows\/ci.yml/);
    } else {
      await assert.rejects(publishProposal(bytes, expected, api, registry));
      assert.equal(f.writes.length, 0);
    }
  }
  for (const content of [null, Buffer.from('name: new workflow').toString('base64')]) {
    const f = fakeApi();
    await assert.rejects(
      publishProposal(
        canonical(
          proposal([
            { path: '.github/workflows/ci.yml', mode: '100644', before: content === null ? before : null, content },
          ])
        ),
        expected,
        f.api,
        registry
      )
    );
    assert.equal(f.writes.length, 0);
  }
});

test('HTTP transport uses fixed GitHub origin, serialized data and sanitized errors', async () => {
  const observed = [];
  const api = githubApi('synthetic-token', async (url, options) => {
    observed.push([url, options]);
    return new Response(JSON.stringify({ message: 'synthetic-private-error' }), { status: 403 });
  });
  await assert.rejects(
    api('POST', '/graphql', { query: 'constant', variables: { contents: '$(not-shell)' } }),
    (error) => !String(error).includes('synthetic-private-error')
  );
  assert.equal(observed[0][0], 'https://api.github.com/graphql');
  assert.equal(observed[0][1].redirect, 'error');
  assert.equal(JSON.parse(observed[0][1].body).variables.contents, '$(not-shell)');
  await assert.rejects(api('POST', '//attacker.invalid', {}));
  assert.equal(observed.length, 1);
});

test('artifact redirect never forwards API token to signed storage or follows arbitrary redirects', async () => {
  for (const destination of [
    'https://fixture.blob.core.windows.net/artifact?synthetic-signature',
    'http://attacker.invalid/zip',
    'https://attacker.invalid/zip',
  ]) {
    const observed = [];
    const api = githubApi('synthetic-token', async (url, options) => {
      observed.push([String(url), options]);
      return observed.length === 1
        ? new Response(null, { status: 302, headers: { location: destination } })
        : new Response(zip('synthetic'));
    });
    const result = api.download('/repos/example/plugin/actions/artifacts/1/zip');
    if (destination.startsWith('https://fixture.blob')) {
      await result;
      assert.equal(observed.length, 2);
      assert.equal(observed[1][1].headers, undefined);
      assert.equal(observed[1][1].redirect, 'error');
    } else {
      await assert.rejects(result);
      assert.equal(observed.length, 1);
    }
  }
});

test('generation fixtures preserve locked install/update and skip all npm/tool execution on no-op', async () => {
  for (const noop of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), 'updater-generation-fixture-'));
    const calls = [];
    let temporary;
    try {
      await mkdir(join(root, '.config'));
      const oldConfig = canonical({ version: noop ? tool.version : '7.9.1' });
      await writeFile(join(root, '.config/.cprc.json'), oldConfig);
      await writeFile(join(root, change.path), 'old\n');
      const archive = Buffer.from('synthetic package bytes, never executed');
      const metadata = { ...tool, integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}` };
      const output = join(root, 'output/proposal.json');
      const run = (command, args, options) => {
        calls.push([command, args, options]);
        temporary = dirname(options.env.HOME);
        if (command === 'git') {
          if (args[0] === 'rev-parse') {
            return base + '\n';
          }
          if (args[0] === 'status') {
            return '';
          }
          if (args[0] === 'ls-tree') {
            return (
              `100644 blob ${before}\t${change.path}\0` + `100644 blob ${gitBlob(oldConfig)}\t.config/.cprc.json\0`
            );
          }
          if (args[0] === 'diff') {
            return noop ? '' : '.config/.cprc.json\0' + change.path + '\0';
          }
          if (args[0] === 'ls-files') {
            return '';
          }
        }
        if (command === 'npm') {
          assert(args.includes('--ignore-scripts'));
          return '';
        }
        if (command === process.execPath) {
          assert.equal(args[1], 'update');
          writeFileSync(join(root, change.path), 'new\n');
          writeFileSync(join(root, '.config/.cprc.json'), canonical({ version: tool.version }));
          return '';
        }
        throw new Error('unexpected fixture subprocess');
      };
      await generate(expected, output, {
        root,
        run,
        resolveTool: async () => metadata,
        fetchPackage: async () => archive,
      });
      const bytes = await readData(output);
      const parsed = parseProposal(bytes, expected);
      assert.equal(parsed.changes.length, noop ? 0 : 2);
      const npm = calls.filter(([command]) => command === 'npm');
      assert.equal(npm.length, noop ? 0 : 2);
      if (!noop) {
        assert.equal(npm[0][1][0], 'ci');
        assert.equal(npm[0][2].cwd, root);
        assert.equal(npm[1][1][0], 'install');
      }
      const f = fakeApi();
      const api = async (method, path, body) => {
        const result = await f.api(method, path, body);
        if (path.includes('/git/trees/')) {
          result.tree.push({ path: '.config/.cprc.json', type: 'blob', mode: '100644', sha: gitBlob(oldConfig) });
        }
        return result;
      };
      assert.deepEqual(await publishProposal(bytes, expected, api, async () => metadata), {
        status: noop ? 'noop' : 'created',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
      if (temporary) {
        await rm(temporary, { recursive: true, force: true });
      }
    }
  }
});

test('generation subprocess environment does not inherit credential or runner command-file authority', () => {
  const env = generationEnvironment('/synthetic/home', '/synthetic/tmp', '/synthetic/bin');
  for (const name of [
    'GH_PAT_TOKEN',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GITHUB_ENV',
    'GITHUB_OUTPUT',
    'GITHUB_PATH',
    'ACTIONS_RUNTIME_TOKEN',
    'NPM_TOKEN',
    'NODE_AUTH_TOKEN',
    'NODE_OPTIONS',
    'GIT_ASKPASS',
    'SSH_AUTH_SOCK',
  ]) {
    assert.equal(env[name], undefined);
  }
  assert.equal(env.npm_config_ignore_scripts, 'true');
  assert.equal(env.npm_config_userconfig, '/dev/null');
});
