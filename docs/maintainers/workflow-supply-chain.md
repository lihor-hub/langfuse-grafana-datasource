# Workflow executable pins and token authority

## Scope and verification

All seven checked-in workflows pin external action/reusable-workflow `uses`
references to full commit SHAs, with reviewed version comments. The validator
container is pinned by OCI digest. This is reference hardening, not a claim
that external code is sandboxed, fully audited or free of vulnerabilities.
No plugin runtime, dependency lock, published version, signing or protection
setting changes are part of this work.

On **2026-11-29**, each existing version tag was resolved through the GitHub Git
Refs API in its official repository. The commit below is the peeled target;
no action major/minor version was substituted. Floating major aliases were
cross-checked against their corresponding versioned tags. Existing pinned
Grafana/Go action commits were checked too. The machine-readable review inventory
is [`workflow-pins.json`](../../tests/configuration/workflow-pins.json).

| Action                                    | Reviewed upstream version | Commit                                     |
| ----------------------------------------- | ------------------------- | ------------------------------------------ |
| `actions/checkout`                        | `v7.0.1` (existing `v7`)  | `3d3c42e5aac5ba805825da76410c181273ba90b1` |
| `actions/setup-node`                      | `v7.1.0`                  | `949feb2413d6458794dcd2491c4babbbce0c15c1` |
| `actions/setup-go`                        | `v7.1.0` (existing `v7`)  | `d8cbb8045d7f43706b9177cceb36c1f91a6644d5` |
| `actions/upload-artifact`                 | `v7.0.2` (existing `v7`)  | `cf430e030ddbb5b0abf93d22962f4752f3646cd9` |
| `actions/download-artifact`               | `v8.0.2` (existing `v8`)  | `9000827ccba6bdab643e8b6fd33ac0654aef8333` |
| `grafana/plugin-actions/e2e-version`      | `e2e-version/v4.0.1`      | `e7022755532ccbdcd470c999be9155e7d257dd8a` |
| `grafana/plugin-actions/wait-for-grafana` | `wait-for-grafana/v1.0.5` | `4205a0824a13b71fdb9b9b49f28f5f72b754f81f` |
| `grafana/plugin-actions/bundle-size`      | `bundle-size/v1.1.2`      | `dfa9631cf7a2077d75d1d374935813156a770419` |
| `grafana/plugin-actions/is-compatible`    | `is-compatible/v1.1.0`    | `3ead4fe1bf6b7b8f6905513d0b8c986f4bc4754a` |
| `golangci/golangci-lint-action`           | `v9.3.0`                  | `ba0d7d2ec06a0ea1cb5fa41b2e4a3ab91d21278a` |
| `magefile/mage-action`                    | `v4.0.0`                  | `a662bd8c29d8106879588cfff83b2faf6e6f59db` |

Review a future update using the official repository, not an arbitrary fork or
an unverified copied SHA. Resolve the tag using `gh api
repos/OWNER/REPO/git/ref/tags/TAG`; peel annotated tags through `git/tags` until
the object is a commit. Inspect that commit's action metadata, executable code,
composite child actions, credential inputs, permissions and runtime requirements.
Update workflow SHA, version comment and inventory together in a reviewed PR.
Do not automatically rewrite an immutable pin merely because a tag moved.

## Validator image provenance and invocation

The existing Docker Hub `grafana/plugin-validator-cli:latest` and versioned
`v0.57.0` resolved to the **same** OCI index during review:

- Index: `sha256:6c02390426dc9492ebc8295d5a2844c45dd8b49199b3fd7c5648873a905f6ec2`.
- Linux amd64 manifest: `sha256:eb8c285da08efd314969d1b3e9b41f40ed2129800c7652edc5cadee128412e95`.
- OCI version: `v0.57.0`; source: `https://github.com/grafana/plugin-validator`.
- OCI revision: `5a53e3bcd08d87a6dbc883f730b6f8c25f19100d`, independently matching
  official GitHub tag `plugin-validator/v0.57.0`.

Registry manifest bytes were hashed to verify the returned digests. Image
platform and labels were checked after pulling by digest; this is provenance
cross-checking, not a claim of independent image signing/attestation validation.
The current CI Ubuntu runner is Linux amd64; an architecture change requires
review of available platform manifests, not silent fallback to `latest`.

CI preserves an explicit Docker CLI invocation, now with an immutable image,
`--rm`, and only the built ZIP mounted read-only at `/archive.zip`. Required
arguments remain `-analyzer=metadatavalid /archive.zip`. `--pull=always` cannot
change the selected image bytes because the reference includes its digest.
Unlike a native GitHub `docker://` action, this invocation does **not** mount the
runner Docker socket or pass Actions runtime credential environment variables
into the validator container. Native container actions automatically receive
those resources, so using one merely for simpler YAML image inspection would
unnecessarily broaden validator authority.

The digest-pinned image was executed locally against the packaged candidate
with the required analyzer: exit 0. It fetches Grafana's schema over HTTPS; the
metadata analyzer is not an offline or complete source-enabled/catalog scan.
No validator credentials are provided.

## Minimum authority, especially the updater

| Workflow                                           | Explicit `GITHUB_TOKEN` permissions                                              | Reason                                                                                                                       |
| -------------------------------------------------- | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| CI, unsigned release, readiness, API compatibility | `contents: read`                                                                 | Checkout/read checks only; no signing or publication permissions. API compatibility comments stay disabled.                  |
| Create Plugin Update                               | Generation: `contents: read`; fresh publisher: `contents: read`, `actions: read` | Fresh exact-base checkouts; publisher reads same-run artifact. Only its final trusted step receives the separate PAT.        |
| Bundle Stats                                       | `contents: read`, `actions: read`, `pull-requests: write`                        | Reads the main-run stats artifact and creates/updates/deletes its PR report comments. No contents/workflows write is needed. |

The updater now uses repository-owned modules and two fresh GitHub-hosted jobs,
not the upstream updater composite. Generation is a same-commit local reusable
workflow called without passed/inherited secrets or an environment secret store;
its implicit `GITHUB_TOKEN` is read-only. This uses GitHub's explicit reusable
workflow secret-passing contract, not just omission of token environment variables. See [ADR-0004](../adr/0004-isolate-create-plugin-publication.md)
for the decision and [updater isolation](updater-isolation.md) for the data
contract, review policy, limits and recovery. The generator resolves an exact
create-plugin version and verifies registry SHA512 tarball integrity before
execution. It receives no PAT, persisted checkout credentials or npm credentials;
subprocess environments exclude runner command files and tokens.

The publisher checks out the workflow's exact main SHA in a separate workspace.
It performs no npm install/test, generated imports, shell-source, hooks or Git
patch application. It validates raw artifact bytes **without extracting paths**,
then validates provenance and original blobs independently against GitHub.
Only its final step explicitly maps `GH_PAT_TOKEN` into the environment. The
entire publisher job, Actions and runner context remain credential-trusted;
step environment scoping is not execution isolation. Validated file contents are sent
as API data using an expected-head commit operation and a fixed branch. Only a
draft, human-reviewed PR is created. Sensitive scaffold workflows are explicitly
allowlisted and restricted to immutable action-pin/comment edits preserving all
other trusted base bytes; drafts alone do not prevent pre-review workflow runs.
Dropping workflow-write permission would break those bounded pin proposals.
Job `GITHUB_TOKEN` permissions do not constrain the separate PAT.

For a maintainer-managed `GH_PAT_TOKEN`, the required configuration is:

- A **fine-grained** PAT with the appropriate resource owner and **only this
  repository selected**, never all repositories or organization administration.
- Repository **Contents: read and write**, **Pull requests: read and write**,
  **Workflows: read and write**; Metadata read is implicit. Do not add Issues,
  Actions write, administration, packages or unrelated account permissions.
- Explicit expiration: shortest practical lifetime; prefer **7 days**, no more
  than **30 days**, with a maintainer renewal/review reminder before it expires.
  The monthly action will fail if an expired token is not renewed; do not solve
  that by creating an unbounded token or bypassing branch rules.
- Store only as the repository Actions secret `GH_PAT_TOKEN`. Never paste it in
  source, command arguments, PRs, logs or chat. Review the updater's diff and
  workflow changes before any authorized merge.

These are configuration requirements, **not assertions about the current
secret**. No token value, actual scopes, expiration or secret metadata were
read or changed for this work. A workflow `permissions` map constrains only
`GITHUB_TOKEN`, **not the PAT**. A classic `repo`/`workflow` token cannot provide
the same selected-repository boundary; broad classic tokens are not recommended
as an equivalent configuration.

The updater remains manual/monthly only; it is not enabled on untrusted PR
triggers. A repository-scoped, short-lived installation token would reduce
standing credential lifetime, but requires separately approved GitHub App
registration/installation, permissions, key storage and renewal/error handling.
No App, App secret or replacement token is assumed or introduced here. Migrate
only after that maintainer setup and action compatibility have been verified;
do not disable or leave broken automation as a substitute.

## Residual executable and dependency risk

A SHA pin fixes the action checkout, not everything it later downloads or runs.
The dynamic updater package and its transitive dependencies remain untrusted
code, but execute only in the disposable PAT-free generation job. Registry
SHA512 integrity is not independent signature/attestation verification, nor a
claim that a package is safe. The publisher is trusted code and its standing
PAT retains write authority. Allowed generated configuration/workflow/dependency
proposals can still be harmful; draft status, human review and ordinary PR
checks are essential. An allowlist is not semantic program verification.

Bundle/API actions also install dependencies or fetch current API tooling; the
API compatibility action retains its own Node 22 tool environment. This work
does not make their resolution hermetic or change their existing authority.
The updater jobs and bundle reporter use Node 24 to match `.nvmrc` and the
repository's `>=24.15.0 <25` engine. No Node floor or plugin lockfile is changed. Normal build/test setup still reads `.nvmrc`; exact CI results remain
the compatibility evidence. Dynamic E2E host resolution and existing backend
helper-tool version inputs are intentionally unchanged, not silently declared
immutable by this action/container pin policy.

## Regression coverage and evidence

`src/workflowSecurity.test.ts` runs automatically in ordinary Jest/CI and unsigned
release unit suites; no extra package script or dependency is needed. It parses
YAML and inspects job/step `uses`, including conditional steps and reusable
workflow paths, plus native job/service container image fields. It accepts
repository-local actions and digest-pinned Docker references, rejects
tags/dynamic/short refs, and checks external pins against the
review inventory. Shell text and commented examples are not mistaken for action
execution. The dedicated validator assertion runs the parsed step through
Bash with a harmless temporary `docker` argv-recording stub and a synthetic-only
environment. This uses native shell parsing rather than a fragile command regex,
including quoted workspace paths with spaces and line continuations. It checks
the exact image digest, analyzer arguments, cleanup and sole read-only ZIP mount;
runner token forwarding or a socket mount fails the regression. Bash is required
for this check, as it is for the Ubuntu workflow itself. No real Docker command
or credentialed updater is executed by the unit test.

Tests also enforce explicit effective token permissions without job escalation,
non-persisted checkout credentials, updater-only PAT references and manual/monthly
triggers, disabled API comments, and compatible updater/bundle Node inputs.
`scripts/updater-isolation.test.mjs` additionally runs under native Node in CI
and readiness, using malicious JSON/ZIP fixtures and a deterministic injected
GitHub transport without credentials or remote writes. See its focused guide
for the positive and negative isolation cases. Positive/negative fixtures
protect the policy itself. Tests first failed
against the previous workflows, then passed after hardening. The PR records the
exact final-head six-Grafana-host CI, bundle comparison, API and readiness results.
No signing/release dispatch, tag, merge, credential change or protection change
is necessary or authorized by these checks.
