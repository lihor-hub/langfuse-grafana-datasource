# Unsigned archive preparation — issue #15

## Result and dependency order

This completes local unsigned archive preparation for
[#15](https://github.com/lihor-hub/langfuse-grafana-datasource/issues/15), not a
published release, signed plugin, catalog approval or production endorsement.
The accompanying PR records its exact final HEAD and fresh CI URLs. Its closing
reference is conditional on the prerequisite integration described here; do not
close issues manually or merge without maintainer authorization.

The isolated branch is based on PR #72 commit
`f4d495815767f2926e8a5b3e09b2de617b070e2f`, including current main at
`fe5ba9b2cb2c5559e561a93d7000baf7c3790d30`. Integrate **#71, then #72, then this
PR**. This PR targets main to run its normal CI; its inherited #72 diff drops
out after that prerequisite is merged. At preparation time #71 and #72 are
open; #72 supplies the durable real-host #2 checkpoint. The other explicit
blockers (#7, #13 and #14) are closed. No merge or direct issue closure is performed here.
The [original #67 audit](delivery-issues.md) is historical; its missing fresh
bundle/browser/real-host evidence is superseded by the subsequent runs and
checkpoint, not silently treated as having passed at that earlier commit.

The approved frontend-only/read-only specification, implementation Tasks 9–12,
repository rules, release/catalog runbooks and ADR-0001/0002/0003 were reviewed.
No runtime, adapter, dependency, version, compatibility floor or product policy
is changed by this preparation. Tests now protect independent archive inputs,
not just repeated packaging of one input directory.

## Exact artifact and real-host evidence reuse

Fresh production build under Node **24.18.0** and the unchanged lockfile produces
plugin **0.2.1**, with the following hashes:

| Artifact                    | Digest                                                             |
| --------------------------- | ------------------------------------------------------------------ |
| ZIP SHA-256                 | `5dbe29cb445098ab1b33f10cf3c3ba719c98a1189ec6fa7f77a65b53e2762880` |
| ZIP SHA1                    | `9eb2f531602f8fa355c1aa8885d92fb199100462`                         |
| `module.js` SHA-256         | `711e105a10e6813c7eefd7834bdb74ef363e96d7087062331d6f19a898bcdc79` |
| `package-lock.json` SHA-256 | `b7c9b45662163f3066970022776fafce0a6ae09bda50473d6084f50ede755f47` |

The complete freshly built ZIP, not only its version or module, compares
byte-for-byte equal to the retained PR #72 real-tested ZIP. Two independent
copies of the fresh `dist` tree were prepared with deliberately different file
permissions and timestamps, then independently packaged. Both ZIP byte streams
again equal that same real-tested ZIP; SHA1 and SHA256 sidecars were recomputed
and verified. Temporary preparation trees were deleted after comparison.

This justifies reuse of the [real #2 checkpoint](real-langfuse-issue2.md) on
Langfuse **4.88.0** and Grafana **13.3.2**: the exact runtime/archive installed in
that native browser Save & Test and read-smoke run has not changed. No claim is
transplanted to a different runtime artifact. No second real stack is provisioned.
PR #71 adds browser verification/provisioning context, not runtime code or
packaged files; its delta was inspected for this identity assessment. A future
change to runtime, dependencies, assets or configuration invalidates this reuse
unless relevant identity/compatibility is re-established. A new build date may
change metadata and archive bytes; never call a different ZIP the same artifact.

## Acceptance criterion map

| #15 criterion                                                                          | Implementation and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Minimum and pinned current Grafana deterministic E2E                                   | PR #72 final-head [CI 46262670087](https://github.com/lihor-hub/langfuse-grafana-datasource/actions/runs/46262670087) passed **12.3.11, 12.4.16, 13.0.14, 13.2.7, 13.3.2 and nightly** with identical runtime. Require the archive PR's own final-head six-host CI too; its PR body records results. Matrix resolution is dynamic; 13.3.2 is the exact supported current version used here, not a promise that a future resolution is tested. Nightly is additional evidence.                        |
| Formatting, lint, types, unit/component/E2E, build, metadata, secrets, lock and bundle | Fresh local checks below pass. Fresh PR bundle comparison and six-host CI must be green at final HEAD. The unchanged lock and advisory assessment are documented below. Local production module matches the checkpoint bytes; this is stronger than an unchanged source-only comparison.                                                                                                                                                                                                             |
| Deterministic versioned archive/checksum automation                                    | `scripts/package-plugin.mjs` normalizes file order, permissions and 1980 UTC timestamps; writes `<id>-<version>.zip`, SHA1 and SHA256. `.github/workflows/release.yml` invokes the same tested code as an unsigned preparation job, with no publication or signing rights. No release-workflow dispatch, tag or manual archive upload was initiated for this verification; ordinary PR CI retains its existing compiled-build artifact behavior.                                                     |
| Compiled assets, metadata, docs; no secrets/credential fixtures                        | Local validator passes **20 files**. ZIP contains module/map, plugin metadata, README/CHANGELOG/LICENSE/NOTICE, eight user guides, four images and the synthetic dashboard. No tests, environment files, generated keys, real-host setup/config or credential-bearing datasource provisioning are included. Text files and map pass the secret scanner; no raw real-host captures were retained. Images are previously reviewed synthetic dashboard assets and the unchanged official Langfuse logo. |
| Environment-only opt-in real smoke                                                     | `tests/smoke/real-langfuse.test.mjs` consumes only `LANGFUSE_BASE_URL`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY` from process environment, skips without all three, rejects redirects and credential-bearing URLs, performs bounded reads and never snapshots returned data. Synthetic fixture tests cover this contract; PR #72 records the actual successful direct-read smoke against the identical artifact's real test stack.                                                               |
| Maintainer version/validation/signing/rollback/catalog instructions                    | `docs/maintainers/releasing.md` and `grafana-catalog-launch.md` cover all stages. Runbook now distinguishes authorized local unsigned staging from a separately authorized draft-release download, and requires identity checks before reusing real-host evidence.                                                                                                                                                                                                                                   |
| Maintainer-controlled license/signing/catalog gates                                    | Existing Apache-2.0 selection and trademark notices remain. Workflow regression tests prevent signing credentials/signing in ordinary CI and unsigned automation. No signing credential, tag, release, catalog submission, archive publication or protection change is used or authorized here.                                                                                                                                                                                                      |

## Lockfile, advisory and bundle assessment

Lockfile v3 is unchanged from the real checkpoint and main: **1,387** package
entries, all resolved URLs on `registry.npmjs.org`, all resolved packages carrying
integrity hashes. `npm ci` succeeds with lifecycle hooks disabled by repository
policy. Exact Grafana frontend packages remain **13.3.1**, installed React and
React DOM **19.3.1**, `@langfuse/core` **5.10.0**; no update, forced fix, override
change or compatibility-floor change was made. The approved scoped FTP override
and its real loopback regressions are preserved.

Fresh `npm audit --json` reports **30 findings: 26 moderate, 4 low, zero high or
critical** (exit 1). `npm audit --omit=dev --json` reports **8 moderate**, zero
other severities (exit 1). These are package/caller-chain counts, not independent
exploitable plugin routes. Production-declared chains are Grafana packages,
`i18next`/`i18next-pseudo` and `react-router` compatibility packages. Remaining
development chains include Jest/coverage and glob/minimatch, plus Markdown
math/KaTeX. Suggested fixes include incompatible Grafana downgrades, Jest 29,
glob 14 and Markdown-lint downgrades; none were applied or approved as a shortcut.

Production webpack reports **zero errors/warnings**, `module.js` **85,935 bytes
raw / 21,950 bytes gzip (level 9)**. Module graph inspection finds only
`grafana-public-path.js` from `node_modules`; Grafana/React remain host externals,
and the generated Langfuse SDK is not bundled (ADR-0001). The checkpoint module
and fresh module are exactly equal. Direct Grafana packages declare Apache-2.0;
React/React DOM/Langfuse core declare MIT. The official Langfuse mark remains a
third-party trademark, not part of the repository's Apache license grant.
This assessment does not waive host vulnerabilities, development supply-chain
risk, a complete release license review or future advisory changes. Zero highs
is **not** a clean bill of health or permission to publish.

## Fresh local checks and validator scope

Passed: `npm ci`, formatting, lint, TypeScript, **471 Jest tests / 29 suites**,
**9 fixture tests**, **9 release-tool tests**, **2 local-checkpoint safety tests**,
secret scan, production build, local metadata/package validation, packaging,
repository validation, link checks, Markdown lint and `git diff --check`.

The additional release-tool test creates two independent synthetic trees in
opposite creation orders with different modes/times. It compares ZIP bytes,
asserts sorted exact member names, reads every member, independently verifies
both digest sidecars, and rejects missing referenced assets, symlinked inputs
and mismatched versions. All temporary test trees are removed. The same
independent-tree normalization was exercised on the actual 20-file candidate.

Official Grafana **plugin-validator 0.57.0** was downloaded from its official
versioned GitHub release and verified against its published SHA256 checksum.
Its **`metadatavalid` analyzer exits 0** on the exact ZIP above. The final-head
CI metadata analyzer is an additional independent gate. Neither is represented
as a full source-enabled/catalog validator pass. Historical source-aware
validator results in the dependency remediation record remain historical;
publisher organization registration and catalog/signature criteria remain
separate maintainer gates. A metadata pass does not authorize catalog submission.

## Cleanup and remaining authority

The PR #72 worker removed its owned real containers, network, volumes, loopback
relays, extracted private installation and generated credentials after retaining
sanitized evidence. This preparation reused only retained unsigned build bytes;
it did not access old credentials or resurrect the stack. Its temporary copy
and archive-test directories were removed. Local unsigned `dist`/`artifacts`
remain ignored for parent verification; no archive was uploaded or published.
Public validator tooling may remain in the temporary tooling cache.

The final-head PR checks and merge prerequisites must be reviewed before
integration. Signing, publisher registration, catalog approval, production host
security and published-download clean-install acceptance remain explicit later
release gates. Completing this unsigned preparation does not assert them or
require performing any prohibited privileged action.
