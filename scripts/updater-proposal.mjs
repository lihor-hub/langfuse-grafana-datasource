import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

export const LIMITS = Object.freeze({
  files: 64,
  file: 1536 * 1024,
  total: 2 * 1024 * 1024,
  json: 3 * 1024 * 1024,
  zip: 4 * 1024 * 1024,
});
// Exact scaffold paths reviewed against create-plugin 10.0.0 templates/migrations.
// No directory wildcard, updater code, action, runtime source or self-modifying workflow.
export const ALLOWED = new Set([
  '.config/.cprc.json',
  '.config/.prettierrc.js',
  '.config/Dockerfile',
  '.config/README.md',
  '.config/AGENTS/e2e-testing.md',
  '.config/AGENTS/instructions.md',
  '.config/AGENTS/skills/build-plugin.md',
  '.config/AGENTS/skills/validate-plugin.md',
  '.config/bundler/constants.ts',
  '.config/bundler/copyFiles.ts',
  '.config/bundler/externals.ts',
  '.config/bundler/utils.ts',
  '.config/docker-compose-base.yaml',
  '.config/entrypoint.sh',
  '.config/eslint.config.mjs',
  '.config/jest-setup.js',
  '.config/jest.config.js',
  '.config/jest/mocks/react-inlinesvg.tsx',
  '.config/jest/utils.js',
  '.config/supervisord/supervisord.conf',
  '.config/tsconfig.json',
  '.config/types/bundler-rules.d.ts',
  '.config/types/setupTests.d.ts',
  '.config/types/webpack-plugins.d.ts',
  '.config/webpack/BuildModeWebpackPlugin.ts',
  '.config/webpack/webpack.config.ts',
  '.config/playwright.config.ts',
  '.config/rspack/BuildModeRspackPlugin.ts',
  '.config/rspack/DiagnosticsRspackPlugin.ts',
  '.config/rspack/LicenseRspackPlugin.ts',
  '.config/rspack/LiveReloadRspackPlugin.ts',
  '.config/rspack/PluginCssRspackPlugin.ts',
  '.config/rspack/rspack.config.ts',
  '.github/workflows/ci.yml',
  '.github/workflows/release.yml',
  '.github/workflows/is-compatible.yml',
  '.github/workflows/bundle-stats.yml',
  '.cprc.json',
  '.prettierrc.js',
  'docker-compose.yaml',
  'eslint.config.mjs',
  'jest.config.js',
  'jest-setup.js',
  'playwright.config.ts',
  'tsconfig.json',
  'package.json',
  'package-lock.json',
]);
export function requireSafe(condition) {
  if (!condition) {
    throw new Error('Updater data rejected.');
  }
}
export const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
export const canonical = (value) => Buffer.from(JSON.stringify(value) + '\n');
export const gitBlob = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
function keys(value, expected) {
  requireSafe(value && typeof value === 'object' && !Array.isArray(value));
  requireSafe(Object.keys(value).sort().join('|') === expected.sort().join('|'));
}
export function context(value) {
  requireSafe(
    value &&
      /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value.repository) &&
      sha(value.base) &&
      /^[1-9][0-9]{0,19}$/.test(value.run)
  );
  return value;
}
export function checkTool(tool) {
  keys(tool, ['version', 'tarball', 'integrity']);
  requireSafe(typeof tool.version === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(tool.version));
  requireSafe(tool.tarball === `https://registry.npmjs.org/@grafana/create-plugin/-/create-plugin-${tool.version}.tgz`);
  requireSafe(typeof tool.integrity === 'string' && /^sha512-[A-Za-z0-9+/]{86}==$/.test(tool.integrity));
}
function content(bytes) {
  requireSafe(bytes.length <= LIMITS.file);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  requireSafe(!/\p{Cc}/u.test(text.replace(/[\t\n\r]/g, '')));
  // Defense in depth only; not a proof against arbitrary-format or encoded secrets.
  requireSafe(!/\b(?:[ps]k-lf-[\w-]{8,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,})\b/.test(text));
  return text;
}
export function parseProposal(bytes, expected) {
  try {
    context(expected);
    requireSafe(Buffer.isBuffer(bytes) && bytes.length <= LIMITS.json);
    const p = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    requireSafe(canonical(p).equals(bytes)); // Also rejects duplicate JSON keys/ambiguous representations.
    keys(p, ['schema', 'repository', 'base', 'run', 'tool', 'changes']);
    requireSafe(
      p.schema === 1 && p.repository === expected.repository && p.base === expected.base && p.run === expected.run
    );
    checkTool(p.tool);
    requireSafe(Array.isArray(p.changes) && p.changes.length <= LIMITS.files);
    const seen = new Set();
    let total = 0;
    for (const entry of p.changes) {
      keys(entry, ['path', 'mode', 'before', 'content']);
      requireSafe(typeof entry.path === 'string' && ALLOWED.has(entry.path) && !seen.has(entry.path.toLowerCase()));
      seen.add(entry.path.toLowerCase());
      requireSafe(entry.mode === '100644' && (entry.before === null || sha(entry.before)));
      if (entry.content === null) {
        requireSafe(
          entry.before !== null && !['package.json', 'package-lock.json', '.config/.cprc.json'].includes(entry.path)
        );
      } else {
        requireSafe(typeof entry.content === 'string' && entry.content.length <= Math.ceil(LIMITS.file / 3) * 4);
        const decoded = Buffer.from(entry.content, 'base64');
        requireSafe(decoded.toString('base64') === entry.content);
        const text = content(decoded);
        if (entry.path.endsWith('.json')) {
          const json = JSON.parse(text);
          requireSafe(json && typeof json === 'object' && !Array.isArray(json));
        }
        total += decoded.length;
        requireSafe(total <= LIMITS.total && gitBlob(decoded) !== entry.before);
      }
    }
    return p;
  } catch {
    throw new Error('Updater data rejected.');
  }
}

async function noSymlinkPath(file) {
  const absolute = resolve(file);
  let current = dirname(absolute);
  while (true) {
    const stat = await lstat(current);
    requireSafe(stat.isDirectory() && !stat.isSymbolicLink());
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  requireSafe((await realpath(dirname(absolute))) === dirname(absolute));
}
export async function readData(file, limit = LIMITS.json) {
  await noSymlinkPath(file);
  const initial = await lstat(file);
  requireSafe(initial.isFile() && !initial.isSymbolicLink());
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    requireSafe(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o111) && stat.size <= limit);
    // Bound the read even if a concurrent writer grows the file after fstat.
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    requireSafe(bytesRead <= limit && bytesRead === stat.size);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
export async function collectChanges(root, paths, snapshot) {
  requireSafe(paths.length <= LIMITS.files);
  const original = new Map(snapshot.map((entry) => [entry.path, entry]));
  const changes = [];
  for (const path of [...new Set(paths)].sort()) {
    requireSafe(ALLOWED.has(path));
    const prior = original.get(path);
    requireSafe(!prior || prior.mode === '100644');
    const file = join(root, path);
    await noSymlinkPath(file);
    let stat;
    try {
      stat = await lstat(file);
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }
    }
    const bytes = stat ? await readData(file, LIMITS.file) : null;
    changes.push({ path, mode: '100644', before: prior?.sha ?? null, content: bytes?.toString('base64') ?? null });
  }
  return changes;
}
