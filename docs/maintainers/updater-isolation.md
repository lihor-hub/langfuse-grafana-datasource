# Create-plugin updater isolation

The monthly and manual **Create Plugin Update** workflow runs only on `main`.
It proposes maintenance changes for human review; it does not approve, merge,
sign, tag, release or publish plugins. [ADR-0004](../adr/0004-isolate-create-plugin-publication.md)
records the architectural decision. No GitHub App or infrastructure setup is
required, and no actual PAT settings are inspected by these tools.

## Execution boundary

1. **Generate**, on a fresh GitHub-hosted runner in local reusable workflow
   `cp-generate.yml`: the caller passes **no secrets** (no mapping or `inherit`),
   the callee declares none and selects no environment secret store. GitHub's
   [explicit secret-passing contract](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows#passing-inputs-and-secrets-to-a-reusable-workflow)
   leaves only the implicit read-only `GITHUB_TOKEN`; this is more than merely
   omitting secret environment variables. The local call uses the caller's same
   commit. Check out the exact workflow base SHA without persisted credentials;
   discover the exact stable
   `@grafana/create-plugin` version from npm; record version, registry tarball
   URL and SHA512 integrity; download and verify bytes. Matching scaffold/tool
   versions emit a no-op without npm/tool execution. Otherwise install locked
   root dependencies, install that exact tarball outside the repository, and run
   its update command, with lifecycle scripts disabled throughout. Updater subprocesses get a fresh HOME, no npm config/token,
   no PAT, no runner command-file paths and no inherited token environment.
   Dynamic/transitive code is still untrusted. Do not run this dynamic generator
   on a maintainer workstation that contains credentials.
2. Emit only `proposal.json` to fixed artifact `create-plugin-proposal`, retained
   for one day. It is canonical JSON: schema 1, repository, base SHA, run ID,
   exact tool metadata and file entries `{path, mode, before, content}`. Mode is
   always `100644`; `before` is the original Git blob ID or null; `content` is
   canonical base64 UTF-8 text or null for deletion. This is data, not a trusted
   patch/tree, executable archive or authenticity attestation.
3. **Publish**, on a different fresh GitHub-hosted runner: check out trusted
   scripts only at `${{ github.sha }}` under `trusted/`. The workflow is main-only;
   generation outputs cannot choose its ref or executable paths. No dependency
   install, proposed checkout, hooks, generated imports or generated tests occur.
   Read-only `GITHUB_TOKEN` has `contents: read` and `actions: read` to select the
   fixed artifact from this exact run/main SHA/workflow. The ZIP is parsed in
   memory without filesystem extraction, after checking the service's SHA256
   artifact digest. Exactly one regular `proposal.json`
   entry is accepted, including common stored/deflated and data-descriptor ZIPs.
   Original archive paths/modes are never applied to disk.
4. A trusted step validates the JSON and stores it under the publisher's private
   runner-temp directory. No changes means the final credentialed step is
   skipped. Otherwise only that final step explicitly maps `GH_PAT_TOKEN` into
   its environment. The entire publisher job/runner context is credential-trusted;
   step environment scoping is not a separate execution-isolation boundary.
   The publisher revalidates
   the proposal, independently reads exact-version registry metadata and the
   exact base Git tree, checks current main and original blob modes/IDs, and
   submits contents through GitHub APIs. API errors/responses, signed download
   URLs, file contents and credentials are never printed.

The package checksum authenticates bytes relative to npm's TLS-protected
metadata, not independent package signing or safe behavior. Generator claims
are rechecked, not trusted. Reviewable generated code can remain harmful even
when it fits the schema: this boundary prevents its execution **in the publisher**,
not every possible harmful effect after a human merges a proposal.

## Change policy and bounds

The authoritative exact-path allowlist is
[`scripts/updater-proposal.mjs`](../../scripts/updater-proposal.mjs). It was
reviewed against create-plugin **10.0.0** templates/migrations. There are no
prefix-wide directory permissions. It includes explicit existing/template
`.config` files, selected root scaffold config and package/lock files. All
files must be regular non-executable UTF-8 text; changed JSON must parse as an
object. The publisher checks package scripts against the base package, rejecting
new/changed lifecycle or other scripts. This implementation PR does not itself
change runtime source, package metadata or dependency locks.

Only these scaffold workflows may be proposed: `ci.yml`, `release.yml`,
`is-compatible.yml`, `bundle-stats.yml`. They may change **only immutable action
SHAs and inert version comments**: all other trusted base bytes must remain
identical. No new/deleted workflow, changed job, command, permission or secret
reference is accepted. Draft PRs can execute workflows before human review, so
warnings alone are insufficient. Broader workflow migrations need a separate
maintainer-reviewed change. Permitted pins receive prominent **extra human
review** warnings, as do package/lock changes. Maintainers must keep immutable
pins, security controls, required checks and plugin scope intact; ordinary
workflow-policy tests still reject regressions. The updater/readiness workflows,
`.github/actions`, `.git`, publisher/generator scripts, runtime source and new
unapproved scripts are not permitted. Adding an allowed path requires a separate
review of the trusted policy on main; a generator cannot grant itself access.
Known token-prefix detection is defense in depth only, not a comprehensive
credential scanner or a reason to transport credentials.

Bounds: **64 changes**, **1.5 MiB per file**, **2 MiB total decoded content**,
**3 MiB canonical JSON**, **4 MiB raw ZIP**. Invalid encodings, unknown schema
keys, duplicate JSON keys/files, unexpected members, symlinks, executable modes,
submodules, unsupported ZIP features, CRC mismatches, control/traversal paths,
stale/mismatched provenance and original-blob mismatches fail closed. No generated
content is interpolated into shell commands or workflow expressions. API request
bodies use JSON serialization; file names and branch names are not shell input.

## Bounded publication and recovery

- Workflow concurrency serializes runs and never cancels an active publisher.
- Fixed branch: `automation/create-plugin-update`; maximum one open PR.
- An existing pending PR is **left unchanged** until humans finish review.
  The updater does not overwrite its branch or create another PR.
- A new branch starts at the checked main SHA. GraphQL `createCommitOnBranch`
  supplies `expectedHeadOid`, preventing a concurrent head from being replaced.
  Main and the resulting branch head are checked again before draft PR creation.
  There is no force push, merge, approval, automerge or automatic ready transition.
- Stale main, duplicate PRs, unexpected existing branches, API failures and races
  stop publication. A failure after branch creation can leave an orphan branch;
  maintainers must inspect it and remove it only if they determine it is safe.
  The automation never deletes an unexpected branch to recover on its own.
- For an out-of-policy migration, review the upstream change and make a separate
  policy/update PR; do not loosen the policy dynamically or silently publish a
  partial update. After merging/closing an update PR, remove its reviewed branch
  before the next run. Never disable the monthly schedule as a workaround.
- The existing selected-repository Contents/PR/Workflows-write PAT remains
  required for actual proposals. Follow the lifetime/authority guidance in
  [workflow supply chain](workflow-supply-chain.md); do not print or inspect its
  value or metadata to test this implementation.

## Offline verification

Run `node --test scripts/updater-isolation.test.mjs`. Tests use Node built-ins,
synthetic fixtures and an injected fake API adapter: no PAT, npm tool execution,
GitHub writes or credentialed workflow dispatch. CI/readiness invoke this suite;
ordinary Jest also checks YAML semantics (fresh hosted jobs, exact trusted ref,
no generator secrets, narrow PAT step, no publisher install/generated execution,
fixed artifact, effective read-only job permissions and SHA-pinned actions).
The normal plugin build/test/E2E checks remain unchanged and must pass on the
exact proposed release candidate. A live credentialed updater dispatch is not
part of this change's verification or authorization.
