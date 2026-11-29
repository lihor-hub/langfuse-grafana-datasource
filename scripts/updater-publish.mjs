import { pathToFileURL } from 'node:url';
import { canonical, context, gitBlob, parseProposal, readData, requireSafe, sha } from './updater-proposal.mjs';
import { githubApi, registryPackage } from './updater-transport.mjs';

export const UPDATE_BRANCH = 'automation/create-plugin-update';
const COMMIT =
  'mutation($input: CreateCommitOnBranchInput!) { createCommitOnBranch(input: $input) { commit { oid } } }';
export async function publishProposal(bytes, expected, api, registry = registryPackage) {
  try {
    const p = parseProposal(bytes, expected);
    const metadata = await registry(p.tool.version);
    requireSafe(canonical(metadata).equals(canonical(p.tool)));
    const prefix = `/repos/${expected.repository}`;
    const currentMain = async () =>
      requireSafe((await api('GET', `${prefix}/branches/main`))?.commit?.sha === expected.base);
    await currentMain();
    if (!p.changes.length) {
      return { status: 'noop' };
    }
    const commit = await api('GET', `${prefix}/git/commits/${expected.base}`);
    requireSafe(sha(commit?.tree?.sha));
    const tree = await api('GET', `${prefix}/git/trees/${commit.tree.sha}?recursive=1`);
    requireSafe(tree?.truncated === false && Array.isArray(tree.tree) && tree.tree.length < 5000);
    const original = new Map(tree.tree.map((entry) => [entry.path, entry]));
    for (const change of p.changes) {
      const prior = original.get(change.path);
      requireSafe(
        change.before === (prior?.sha ?? null) && (!prior || (prior.type === 'blob' && prior.mode === '100644'))
      );
      const parts = change.path.split('/');
      parts.pop();
      while (parts.length) {
        const parent = original.get(parts.join('/'));
        requireSafe(!parent || (parent.type === 'tree' && parent.mode === '040000'));
        parts.pop();
      }
      const workflow = change.path.startsWith('.github/workflows/');
      if (workflow || change.path === 'package.json') {
        requireSafe(prior && change.content !== null);
        const blob = await api('GET', `${prefix}/git/blobs/${prior.sha}`);
        requireSafe(blob?.encoding === 'base64' && typeof blob.content === 'string');
        const oldBytes = Buffer.from(blob.content.replace(/\n/g, ''), 'base64');
        requireSafe(gitBlob(oldBytes) === prior.sha);
        const nextText = Buffer.from(change.content, 'base64').toString('utf8');
        if (workflow) {
          // Drafts still execute PR workflows. Preserve ALL authority-bearing YAML.
          // Only existing immutable action SHAs and inert version comments may differ.
          const withoutPins = (text) =>
            text.replace(
              /^([ \t]*(?:-[ \t]+)?uses:[ \t]+[A-Za-z0-9_./-]+@)[a-f0-9]{40}(?:[ \t]+#[ A-Za-z0-9_./()-]*)?[ \t]*$/gm,
              '$1<action-pin>'
            );
          requireSafe(withoutPins(oldBytes.toString('utf8')) === withoutPins(nextText));
        } else {
          const old = JSON.parse(oldBytes.toString('utf8'));
          const next = JSON.parse(nextText);
          const scripts = (pkg) => {
            requireSafe(pkg && typeof pkg === 'object' && !Array.isArray(pkg));
            const value = pkg.scripts ?? {};
            requireSafe(typeof value === 'object' && !Array.isArray(value));
            return Object.entries(value).sort();
          };
          requireSafe(JSON.stringify(scripts(old)) === JSON.stringify(scripts(next)));
        }
      }
    }
    const query = `state=open&base=main&head=${encodeURIComponent(expected.repository.split('/')[0] + ':' + UPDATE_BRANCH)}&per_page=2`;
    const pending = await api('GET', `${prefix}/pulls?${query}`);
    requireSafe(Array.isArray(pending) && pending.length <= 1);
    const branch = await api('GET', `${prefix}/git/ref/heads/${UPDATE_BRANCH}`);
    if (pending.length) {
      const pr = pending[0];
      requireSafe(
        pr.head?.repo?.full_name === expected.repository &&
          pr.head.ref === UPDATE_BRANCH &&
          pr.base?.ref === 'main' &&
          sha(branch?.object?.sha) &&
          pr.head.sha === branch.object.sha
      );
      return { status: 'pending' }; // Never replace files underneath an ongoing human review.
    }
    requireSafe(branch === null); // Unknown/interrupted/closed-PR branches require manual assessment, never force-push.
    await currentMain();
    requireSafe(
      (await api('POST', `${prefix}/git/refs`, { ref: `refs/heads/${UPDATE_BRANCH}`, sha: expected.base }))?.object
        ?.sha === expected.base
    );
    const result = await api('POST', '/graphql', {
      query: COMMIT,
      variables: {
        input: {
          branch: { repositoryNameWithOwner: expected.repository, branchName: UPDATE_BRANCH },
          expectedHeadOid: expected.base,
          message: {
            headline: `chore: propose create-plugin ${p.tool.version}`,
            body: `Generated proposal for run ${expected.run}, base ${expected.base}. Human review required.`,
          },
          fileChanges: {
            additions: p.changes
              .filter((change) => change.content !== null)
              .map((change) => ({ path: change.path, contents: change.content })),
            deletions: p.changes.filter((change) => change.content === null).map((change) => ({ path: change.path })),
          },
        },
      },
    });
    requireSafe(!result.errors && sha(result.data?.createCommitOnBranch?.commit?.oid));
    await currentMain();
    requireSafe(
      (await api('GET', `${prefix}/git/ref/heads/${UPDATE_BRANCH}`))?.object?.sha ===
        result.data.createCommitOnBranch.commit.oid
    );
    const sensitive = p.changes.filter(
      (change) => change.path.startsWith('.github/') || change.path.startsWith('package')
    );
    const pr = await api('POST', `${prefix}/pulls`, {
      title: `chore: review create-plugin ${p.tool.version} proposal`,
      head: UPDATE_BRANCH,
      base: 'main',
      draft: true,
      body: `## Human review required\n\nGenerated files are untrusted proposals, not approved code. No generated code ran with the publication credential. Review all executable configuration before marking ready. Never automerge this proposal.\n\nBase: ${expected.base}\nRun: ${expected.run}\nTool: @grafana/create-plugin ${p.tool.version}\nTarball: ${p.tool.tarball}\nIntegrity (registry SHA512, not independent signing): ${p.tool.integrity}\n\nChanged files:\n${p.changes.map((change) => `- \`${change.path}\``).join('\n')}\n\nExtra workflow/dependency review: ${sensitive.length ? sensitive.map((change) => change.path).join(', ') : 'none of those paths changed; configuration code still needs review'}.\n\nKeep workflow pins, security controls, required checks and plugin scope intact. Source/lock changes outside the updater policy require a separate maintainer decision.`,
    });
    requireSafe(Number.isSafeInteger(pr?.number) && pr.number > 0);
    return { status: 'created' };
  } catch {
    throw new Error('Updater publication stopped safely.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  (async () => {
    const expected = context({
      repository: process.env.EXPECTED_REPOSITORY,
      base: process.env.EXPECTED_BASE,
      run: process.env.EXPECTED_RUN,
    });
    requireSafe(process.env.GH_PAT_TOKEN);
    const bytes = await readData(process.env.PROPOSAL_FILE);
    const result = await publishProposal(bytes, expected, githubApi(process.env.GH_PAT_TOKEN));
    console.log(`Updater publication: ${result.status}.`);
  })().catch(() => {
    console.error('Updater publication stopped safely; inspect trusted configuration and sanitized test results.');
    process.exitCode = 1;
  });
}
