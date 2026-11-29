import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import {
  canonical,
  checkTool,
  collectChanges,
  context,
  parseProposal,
  readData,
  requireSafe,
} from './updater-proposal.mjs';
import { boundedFetch, registryPackage } from './updater-transport.mjs';
export { registryPackage } from './updater-transport.mjs';

export function verifyPackage(bytes, tool) {
  checkTool(tool);
  requireSafe(`sha512-${createHash('sha512').update(bytes).digest('base64')}` === tool.integrity);
}
// Untrusted npm/updater subprocesses inherit no token, runner command-file or npm credentials.
export function generationEnvironment(home, temp, path = process.env.PATH) {
  return {
    PATH: path,
    HOME: home,
    TMPDIR: temp,
    CI: 'true',
    LANG: 'C.UTF-8',
    npm_config_ignore_scripts: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_userconfig: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
  };
}
export async function generate(
  expected,
  output,
  { root = process.cwd(), run = execFileSync, resolveTool = registryPackage, fetchPackage = boundedFetch } = {}
) {
  context(expected);
  const temporary = await mkdtemp(join(tmpdir(), 'create-plugin-generation-'));
  const home = join(temporary, 'home');
  const temp = join(temporary, 'tmp');
  const install = join(temporary, 'tool');
  await Promise.all([home, temp, install].map((path) => mkdir(path)));
  const env = generationEnvironment(home, temp);
  const git = (args) =>
    run('git', args, { cwd: root, env, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 });
  requireSafe(git(['rev-parse', 'HEAD']).trim() === expected.base && git(['status', '--porcelain']).trim() === '');
  const snapshot = git(['ls-tree', '-rz', '--full-tree', 'HEAD'])
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^(\d+) \w+ ([a-f0-9]{40})\t([\s\S]+)$/.exec(entry);
      requireSafe(match);
      return { mode: match[1], sha: match[2], path: match[3] };
    });
  const tool = await resolveTool();
  const bytes = await fetchPackage(tool.tarball, 20 * 1024 * 1024);
  verifyPackage(bytes, tool);
  const archive = join(temporary, 'package.tgz');
  await writeFile(archive, bytes, { mode: 0o600, flag: 'wx' });
  const previousVersion = JSON.parse((await readData(join(root, '.config/.cprc.json'))).toString('utf8')).version;
  // Only this disposable, PAT-free job may install or execute dynamic packages.
  // Match upstream's locked root install before migrations; skip all execution for no-op discovery.
  if (previousVersion !== tool.version) {
    run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], {
      cwd: root,
      env,
      stdio: 'ignore',
      timeout: 300_000,
    });
    run(
      'npm',
      ['install', '--prefix', install, '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', archive],
      { cwd: install, env, stdio: 'ignore', timeout: 300_000 }
    );
    run(process.execPath, [join(install, 'node_modules/@grafana/create-plugin/dist/bin/run.js'), 'update'], {
      cwd: root,
      env,
      stdio: 'ignore',
      timeout: 600_000,
    });
  }
  const paths = [
    ...git(['diff', '--name-only', '-z', 'HEAD']).split('\0'),
    ...git(['ls-files', '--others', '--exclude-standard', '-z']).split('\0'),
  ].filter(Boolean);
  const proposal = { schema: 1, ...expected, tool, changes: await collectChanges(root, paths, snapshot) };
  const data = canonical(proposal);
  parseProposal(data, expected);
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, data, { mode: 0o600, flag: 'wx' });
  console.log(`Updater generation: ${proposal.changes.length} proposed files; exact package integrity checked.`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  generate(
    { repository: process.env.EXPECTED_REPOSITORY, base: process.env.EXPECTED_BASE, run: process.env.EXPECTED_RUN },
    process.env.PROPOSAL_FILE
  ).catch(() => {
    console.error('Updater generation stopped safely; an out-of-policy migration needs maintainer review.');
    process.exitCode = 1;
  });
}
