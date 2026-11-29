# ADR-0004: Isolate create-plugin generation from publication

- Status: Accepted for implementation under the explicit updater-isolation authorization
- Date: 2026-11-29

The scheduled/manual updater must execute current upstream maintenance code,
but that code must never share a runner, process tree or workspace with the
standing publication PAT. Pinning its composite action does not isolate its
nested actions, dynamic packages or later credential use. We replace that
composite with repository-owned generation and publication modules on **separate
fresh GitHub-hosted jobs**, preserving human-reviewed updates without automerge.
This affects maintenance only; ADR-0001/0002/0003 and plugin runtime are unchanged.

## Design and interface

**Generation** runs in a local reusable workflow, called without a `secrets`
mapping or `inherit`, and without an environment secret store. GitHub requires
explicit secret passing to reusable workflows; only the caller's read-only
`GITHUB_TOKEN` is implicit. The local call selects the same commit as its caller.
This makes the no-repository-secrets boundary explicit, beyond subprocess env
hygiene. Generation checks out the workflow's exact main commit with no persisted
credentials, resolves `@grafana/create-plugin` latest to an exact stable version,
records registry tarball URL/integrity and checks SHA512 before installation.
Only this uncredentialed job installs dependencies or executes updater code.
Lifecycle hooks are disabled; generated output is nevertheless attacker-controlled.
The old composite and its mutable child action are not invoked.

Its sole output is a bounded canonical JSON **update proposal**, transported as
a fixed-name, short-retention Actions artifact. It contains repository/base/run
provenance, tool provenance and file changes (safe relative path, regular mode,
base blob ID and base64 UTF-8 content or deletion). No generated checkout, patch,
script, credentials or install tree is transported as trusted executable input.

**Publication** checks out only the workflow's base/main SHA with credentials
persistence disabled. It installs no npm dependencies. Pinned checkout/setup
Actions and repository-owned Node 24 scripts are its only executable inputs.
Artifact ZIP bytes are fetched using the read-only job token and parsed without
filesystem extraction: exactly one regular proposal JSON entry, with bounded
compressed/uncompressed sizes and checked CRC. The generator never controls
artifact selection, local paths, executable arguments or GitHub expressions.

The trusted proposal validator requires exact schema and matching expected
repository/base/run; bounds count/bytes; rejects unsafe paths/types/modes,
symlinks/submodules, duplicates and malformed encoding; and admits only an
explicit list of reviewed scaffold files. No prefix-wide `.config` or workflow
permission is granted. Updater scripts, actions, updater/readiness workflows,
`.git`, new unapproved scripts and runtime source paths are excluded. Existing
scaffold code can be proposed, not trusted or run. Selected existing workflows
may change **only immutable action SHAs and inert version comments**, preserving
every other byte of the trusted base. New/deleted workflows or changes to jobs,
commands, permissions or secrets fail closed: even draft PRs execute workflows
before human review. Broader workflow migrations require a separate maintainer
change, not merely a draft warning. Package proposals must retain base scripts unchanged. Dependency
changes, like workflow changes, are explicitly flagged for extra human review.
This PR itself changes no plugin dependency or runtime file.

The PAT is explicitly mapped only into the final publishing step's environment.
This minimizes exposure, not process authority: the **entire publisher job**,
its pinned Actions and runner context remain credential-trusted. No untrusted
program may execute even before that step. The publisher revalidates all
data, independently compares original blob IDs/modes against the exact base
GitHub tree, checks registry provenance and current main SHA, and submits file
contents as API data. It does not apply a patch, import generated modules,
invoke generated scripts, install/test the proposed tree, or source its files.
The narrow module interface takes an injected GitHub transport so deterministic
local tests use a fake adapter and never require a PAT or remote writes.

## Race handling and review

Workflow concurrency serializes updater runs without cancelling a publisher.
A fixed update branch permits at most one pending update PR. An existing pending
PR is left for review, never force-updated. Unexpected existing branches, stale
base commits, duplicate PRs, modified heads and branch/API races fail closed.
An atomic expected-head commit operation prevents overwriting concurrent work.
Publication creates a **draft PR** with exact base/run/package provenance,
changed-file list and prominent workflow/dependency/code-review warnings.
No approval, ready-for-review transition or merge is automated. A conflicting
or out-of-policy update requires a separate maintainer-reviewed change.

## Consequences and alternatives

Same-job token scoping and a short-lived token alone were rejected as execution
isolation: earlier code can persist and observe later steps. Passing a generated
Git tree/patch into a credentialed checkout was rejected because hooks, scripts,
paths and modes become executable or filesystem authority. A fresh job plus
blindly trusting its artifact was also rejected: job separation does not make
proposed file contents safe. Raw artifact parsing avoids extracting attacker
paths over trusted scripts or runner command files.

Publication still requires a selected-repository PAT with Contents/PR/Workflows
write because explicitly allowed scaffold workflows can change. Its actual scopes and
expiry are not inspected or changed. A trusted publisher or platform compromise
can misuse that authority, and harmful _proposed_ code may remain within allowed
paths. Human review and the existing PR checks/protections remain required;
this is execution separation, not semantic verification of generated programs.
App installation/token migration remains a separate maintainer decision.

Tests must cover ordinary update/no-op/pending-PR paths and adversarial JSON,
ZIP structure, paths, modes, limits, provenance, base/head races, API failures and
redacted error handling. Ordinary CI runs those tests without dispatching this
credentialed maintenance workflow. No signing, plugin publication, tag, external
service, credential or repository-protection change is authorized by this design.
