import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

import { parse } from 'yaml';

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
};
type Permissions = Record<string, string>;
type Job = {
  if?: string;
  needs?: string;
  'runs-on'?: string;
  'timeout-minutes'?: number;
  uses?: string;
  permissions?: Permissions;
  steps?: Step[];
  container?: string | { image: string };
  services?: Record<string, { image: string }>;
};
type Workflow = {
  on: Record<string, unknown> | string[];
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  permissions?: Permissions;
  jobs: Record<string, Job>;
};
const pins = JSON.parse(readFileSync(resolve('tests/configuration/workflow-pins.json'), 'utf8')) as {
  actions: Record<string, { version: string; commit: string }>;
  validator: { image: string; digest: string };
};
const files = readdirSync(resolve('.github/workflows')).filter((file) => /\.ya?ml$/.test(file));
const workflows = Object.fromEntries(
  files.map((file) => [file, parse(readFileSync(resolve('.github/workflows', file), 'utf8')) as Workflow])
);
const validatorRef = `docker://${pins.validator.image}@${pins.validator.digest}`;

// Inspect only executable YAML fields, not comments or arbitrary shell/JSON text.
function executableRefs(workflow: Workflow): string[] {
  return Object.values(workflow.jobs).flatMap((job) => [
    ...(job.uses ? [job.uses] : []),
    ...(job.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : [])),
  ]);
}
function containerImages(workflow: Workflow): string[] {
  return Object.values(workflow.jobs).flatMap((job) => [
    ...(job.container ? [typeof job.container === 'string' ? job.container : job.container.image] : []),
    ...Object.values(job.services ?? {}).map((service) => service.image),
  ]);
}
function isImmutable(ref: string): boolean {
  if (ref.startsWith('./')) {
    return !ref.split('/').includes('..') && !ref.includes('${{');
  }
  if (ref.startsWith('docker://')) {
    return /^docker:\/\/[^\s@]+@sha256:[a-f0-9]{64}$/.test(ref);
  }
  return /^[\w.-]+\/[\w.-]+(?:\/[\w./-]+)?@[a-f0-9]{40}$/.test(ref);
}
function hasSecretReference(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.includes('${{') && /\bsecrets\b/i.test(value);
  }
  return Boolean(
    value &&
    typeof value === 'object' &&
    Object.entries(value).some(([key, entry]) => key.toLowerCase() === 'secrets' || hasSecretReference(entry))
  );
}
const readOnly = { contents: 'read' };
const permissions: Record<string, Permissions> = {
  'ci.yml': readOnly,
  'release.yml': readOnly,
  'cp-update.yml': readOnly,
  'cp-generate.yml': readOnly,
  'repository-readiness.yml': readOnly,
  'is-compatible.yml': readOnly,
  // The existing reporter reads main-run artifacts and creates/updates PR comments.
  'bundle-stats.yml': { contents: 'read', 'pull-requests': 'write', actions: 'read' },
};
function expectedPermissions(file: string, workflow: Workflow): boolean {
  const expected = permissions[file];
  const same = (actual: Permissions | undefined) =>
    actual !== undefined &&
    JSON.stringify(Object.entries(actual).sort()) === JSON.stringify(Object.entries(expected).sort());
  return (
    Boolean(expected) &&
    same(workflow.permissions) &&
    Object.entries(workflow.jobs).every(([name, job]) =>
      file === 'cp-update.yml' && name === 'publish'
        ? JSON.stringify(job.permissions) === JSON.stringify({ contents: 'read', actions: 'read' })
        : same(job.permissions ?? workflow.permissions)
    )
  );
}

describe('workflow executable supply-chain boundaries', () => {
  it.each(Object.entries(workflows))(
    '%s pins every external action and reusable workflow, even conditional steps',
    (_, workflow) => {
      const refs = executableRefs(workflow);
      expect(refs.length).toBeGreaterThan(0);
      for (const image of containerImages(workflow)) {
        expect(isImmutable(`docker://${image}`)).toBe(true);
      }
      for (const ref of refs) {
        expect({ ref, immutable: isImmutable(ref) }).toEqual({ ref, immutable: true });
        if (!ref.startsWith('./') && !ref.startsWith('docker://')) {
          const [action, sha] = ref.split('@');
          expect(pins.actions[action]).toBeDefined();
          expect(sha).toBe(pins.actions[action].commit);
        }
      }
    }
  );

  it.each(Object.entries(workflows))(
    '%s declares the reviewed minimum token permissions without job escalation',
    (file, workflow) => {
      expect(expectedPermissions(file, workflow)).toBe(true);
      const events = Array.isArray(workflow.on) ? workflow.on : Object.keys(workflow.on);
      expect(events).not.toContain('pull_request_target');
      for (const job of Object.values(workflow.jobs)) {
        for (const step of job.steps ?? []) {
          if (step.uses?.startsWith('actions/checkout@')) {
            expect(step.with?.['persist-credentials']).toBe(false);
          }
        }
      }
    }
  );

  it('pins the validator CLI image and passes only a read-only ZIP, not runner tokens or the Docker socket', () => {
    const step = workflows['ci.yml'].jobs.build.steps?.find((step) => step.name === 'Check plugin.json');
    // A native docker:// action automatically receives the runner socket/runtime environment.
    // Preserve the narrower explicit Docker CLI boundary, not just the same analyzer arguments.
    expect(step?.uses).toBeUndefined();
    expect(step?.env).toEqual({ ARCHIVE: '${{ steps.metadata.outputs.archive }}' });
    expect(typeof step?.run).toBe('string');
    const directory = mkdtempSync(join(tmpdir(), 'workflow archive '));
    try {
      // Let Bash parse/expand the real command, including quoted paths and continuations.
      // This stub records argv only: Docker is never invoked and no real credentials enter the child.
      writeFileSync(
        join(directory, 'docker'),
        `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`,
        { mode: 0o755 }
      );
      const args = JSON.parse(
        execFileSync('bash', ['--noprofile', '--norc', '-e', '-c', step!.run!], {
          cwd: directory,
          env: { PATH: `${directory}${delimiter}${process.env.PATH}`, ARCHIVE: 'synthetic.zip' },
          encoding: 'utf8',
          timeout: 5000,
        })
      );
      expect(args).toEqual([
        'run',
        '--rm',
        '--pull=always',
        '-v',
        `${directory}/artifacts/synthetic.zip:/archive.zip:ro`,
        `${pins.validator.image}@${pins.validator.digest}`,
        '-analyzer=metadatavalid',
        '/archive.zip',
      ]);
      expect(isImmutable(`docker://${args[5]}`)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('isolates the updater PAT input from ordinary workflows and keeps it on scheduled/manual runs', () => {
    for (const [file, workflow] of Object.entries(workflows)) {
      if (file !== 'cp-update.yml') {
        expect(hasSecretReference(workflow)).toBe(false);
      }
    }
    const updater = workflows['cp-update.yml'];
    expect(Object.keys(updater.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
    expect(updater.on).toMatchObject({ schedule: [{ cron: '0 0 1 * *' }] });
    expect(Object.keys(updater.jobs).sort()).toEqual(['generate', 'publish']);
    expect(updater.concurrency).toEqual({ group: 'create-plugin-update', 'cancel-in-progress': false });
    expect(updater.jobs.publish.needs).toBe('generate');
    expect(updater.jobs.generate).toEqual({
      if: "github.ref == 'refs/heads/main'",
      uses: './.github/workflows/cp-generate.yml',
    });
    const generator = workflows['cp-generate.yml'];
    expect(Object.keys(generator.on)).toEqual(['workflow_call']);
    expect(generator.on).toEqual({ workflow_call: null }); // No secret/input declarations.
    expect(Object.keys(generator.jobs)).toEqual(['generate']);
    const generate = generator.jobs.generate;
    expect(Object.keys(generate).sort()).toEqual(['if', 'runs-on', 'steps', 'timeout-minutes']); // No environment secret store.
    expect(hasSecretReference(generator)).toBe(false);
    expect(generate['timeout-minutes']).toBe(30);
    expect(updater.jobs.publish['timeout-minutes']).toBe(10);
    for (const job of [generate, updater.jobs.publish]) {
      expect(job['runs-on']).toBe('ubuntu-24.04');
      expect(job.if).toBe("github.ref == 'refs/heads/main'");
      const checkout = job.steps!.find((step) => step.uses?.startsWith('actions/checkout@'))!;
      expect(checkout.with?.ref).toBe('${{ github.sha }}');
      const node = job.steps!.find((step) => step.uses?.startsWith('actions/setup-node@'))!;
      expect(node.with?.['node-version']).toBe(readFileSync(resolve('.nvmrc'), 'utf8').trim());
      expect(node.with?.cache).toBeUndefined();
    }
    expect(JSON.stringify(generator)).not.toMatch(/secrets|GH_TOKEN|GITHUB_TOKEN|GH_PAT_TOKEN/);
    const steps = updater.jobs.publish.steps!;
    expect(steps.filter((step) => step.run).map((step) => step.run)).toEqual([
      'node trusted/scripts/updater-artifact.mjs',
      'node trusted/scripts/updater-publish.mjs',
    ]);
    expect(steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.path).toBe('trusted');
    expect(steps.filter((step) => step.uses).map((step) => step.uses?.split('@')[0])).toEqual([
      'actions/checkout',
      'actions/setup-node',
    ]);
    const publish = steps.at(-1)!;
    expect(publish.env?.GH_PAT_TOKEN).toBe('${{ secrets.GH_PAT_TOKEN }}');
    expect(publish.if).toBe("steps.proposal.outputs.changed == 'true'");
    expect(JSON.stringify(updater).match(/secrets\.GH_PAT_TOKEN/g)).toHaveLength(1);
    const uncredentialed = JSON.parse(JSON.stringify(updater)) as Workflow;
    uncredentialed.jobs.publish.steps!.at(-1)!.env!.GH_PAT_TOKEN = '';
    expect(hasSecretReference(uncredentialed)).toBe(false);
    for (const step of steps.filter((step) => step.run)) {
      expect(step.run).not.toMatch(/npm|npx|git |bash|source|eval|\$\{\{/);
      expect(step.env?.EXPECTED_BASE).toBe('${{ github.sha }}');
      expect(step.env?.EXPECTED_RUN).toBe('${{ github.run_id }}');
      expect(step.env?.EXPECTED_REPOSITORY).toBe('${{ github.repository }}');
      expect(step.env?.PROPOSAL_FILE).toBe('${{ runner.temp }}/updater-publish/proposal.json');
    }
    expect(steps.find((step) => step.id === 'proposal')?.env?.GITHUB_TOKEN).toBe('${{ github.token }}');
    const upload = generate.steps!.find((step) => step.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.with).toEqual({
      name: 'create-plugin-proposal',
      path: '${{ runner.temp }}/updater-output/proposal.json',
      'if-no-files-found': 'error',
      'retention-days': 1,
    });
    const bundle = workflows['bundle-stats.yml'].jobs.compare.steps!.find((step) =>
      step.uses?.startsWith('grafana/plugin-actions/bundle-size@')
    );
    expect(bundle?.with?.['node-version']).toBe(readFileSync(resolve('.nvmrc'), 'utf8').trim());
  });

  it.each(['${{ secrets["TOKEN"] }}', '${{ toJSON(secrets) }}', '${{ SECRETS.TOKEN }}'])(
    'detects secret expressions beyond dot syntax: %s',
    (value) => {
      expect(hasSecretReference({ env: { TOKEN: value } })).toBe(true);
      expect(hasSecretReference({ secrets: 'inherit' })).toBe(true);
      expect(hasSecretReference({ run: 'npm run test:secrets' })).toBe(false);
    }
  );

  it('keeps API reporting read-only without weakening incompatibility failures', () => {
    const step = workflows['is-compatible.yml'].jobs.compatibilitycheck.steps!.find((step) =>
      step.uses?.startsWith('grafana/plugin-actions/is-compatible@')
    );
    expect(step?.with?.['comment-pr']).toBe('no');
    expect(step?.with?.['fail-if-incompatible']).toBe('yes');
  });

  it.each([
    'actions/checkout@v7',
    'grafana/plugin-actions/e2e-version@e2e-version/v4.0.1',
    'owner/repo/.github/workflows/test.yml@main',
    'docker://grafana/plugin-validator-cli:latest',
    'docker://grafana/plugin-validator-cli@sha256:abcd',
    'actions/checkout@${{ inputs.ref }}',
    './actions/../unreviewed',
  ])('rejects mutable or malformed executable reference %s', (ref) => {
    expect(isImmutable(ref)).toBe(false);
  });

  it('supports local actions, pinned subpaths/reusable workflows and digest images without scanning shell strings', () => {
    const sha = 'a'.repeat(40);
    const refs = [
      './.github/actions/local',
      `owner/repo/action@${sha}`,
      `owner/repo/.github/workflows/test.yml@${sha}`,
      validatorRef,
    ];
    expect(refs.every(isImmutable)).toBe(true);
    const fixture = parse(
      `jobs:\n  test:\n    steps:\n      - run: 'echo uses: owner/repo@main'\n      # uses: owner/repo@main\n      - uses: owner/repo@main\n        if: false\n`
    ) as Workflow;
    expect(executableRefs(fixture)).toEqual(['owner/repo@main']);
    expect(executableRefs(fixture).every(isImmutable)).toBe(false);
  });

  it('checks native job and service container images without confusing unrelated strings', () => {
    const fixture = parse(
      `jobs:\n  test:\n    container: node:24\n    services:\n      fixture:\n        image: example.test/fixture@sha256:${'a'.repeat(64)}\n    steps:\n      - run: echo node:24\n`
    ) as Workflow;
    const images = containerImages(fixture);
    expect(images).toEqual(['node:24', `example.test/fixture@sha256:${'a'.repeat(64)}`]);
    expect(images.map((image) => isImmutable(`docker://${image}`))).toEqual([false, true]);
  });

  it('rejects inherited implicit permissions, write-all and job-level escalation', () => {
    for (const yaml of [
      'jobs: {test: {steps: []}}',
      'permissions: write-all\njobs: {test: {steps: []}}',
      'permissions: {contents: read}\njobs: {test: {permissions: {contents: write}, steps: []}}',
    ]) {
      expect(expectedPermissions('ci.yml', parse(yaml) as Workflow)).toBe(false);
    }
  });
});
