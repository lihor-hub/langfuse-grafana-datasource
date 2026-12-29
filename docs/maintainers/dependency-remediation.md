# Bounded dependency security remediation

For the **2026-12-29 current assessment**, see
[the catalog submission remediation](#2026-12-29-catalog-submission-remediation).
Earlier counts, package versions, and validation runs below are historical,
not the current candidate's security status.

The initial compatible-update pass starts at integrated commit `b522af7` and
is recorded below as historical evidence. It used targeted npm resolution,
not `npm audit fix`, overrides or manual transitive version substitution.
A subsequent explicitly authorized, tested FTP override is documented at the
end of this file and supersedes the initial FTP blocker/counts. Production
architecture, direct Grafana/React/Langfuse SDK versions and the Node floor
remain unchanged.

## Initial compatible-update scope and results

Before: `npm audit --json` reported **52 findings**: 20 high, 26 moderate,
6 low, zero critical. After the approved compatible updates: **36 findings**:
7 high, 23 moderate, 6 low, zero critical. Audit exit remains 1. These are
package/advisory-chain counts, not 36 independently exploitable plugin paths.
This is a reduction, **not a clean security scan or permission to release**.

The explicitly approved direct development-tool change is `markdownlint-cli2`
0.23.2 → 0.24.1, whose engine requirement `>=22` accepts this repository's Node
22.22.2 floor. Its upstream exact pins include fixed Markdown-it 15.0.3,
smol-toml 1.9.1 and js-yaml 5.5.0. The initially approved 0.23.3 patch still
pinned vulnerable parsers; the parent separately approved 0.24.1 rather than
forcing overrides. CLI/config behavior and repository Markdown checks pass.

Targeted updates within existing declared ranges:

| Package family                       | Before                 | After                   |
| ------------------------------------ | ---------------------- | ----------------------- |
| brace-expansion                      | 1.1.18 / 2.1.4 / 5.0.9 | 1.1.22 / 2.1.8 / 5.0.13 |
| DOMPurify                            | 3.4.0                  | 3.4.18                  |
| fast-uri                             | 3.1.5                  | 3.1.9                   |
| js-yaml (Istanbul dependency)        | 3.15.1                 | 3.15.2                  |
| nanoid                               | 3.3.17                 | 3.3.20                  |
| source-map-js                        | 1.2.1                  | 1.2.2                   |
| undici                               | 7.29.0                 | 7.30.2                  |
| zod                                  | 4.4.3                  | 4.6.7                   |
| ip-address                           | 10.4.0                 | 10.7.6                  |
| qs                                   | 6.15.3                 | 6.17.1                  |
| serialize-javascript                 | 7.0.7                  | 7.1.4                   |
| postcss-selector-parser              | 7.1.4                  | 7.2.1                   |
| react-use (maintained caller)        | 17.6.0                 | 17.6.1                  |
| js-cookie (via updated caller range) | 2.2.1                  | 3.0.8                   |

The approved Markdown-lint minor also updates its exact globby, js-yaml and
smol-toml pins; npm resolves the associated permitted parser dependencies.
Review the complete lockfile diff, including added/removed parser dependencies.
Clean `npm ci` succeeds with lifecycle hooks still disabled by repository policy.

## Outstanding high findings and blocked options

### FTP/proxy tooling

Installed root chains to `basic-ftp@5.3.1`:

```text
@grafana/sign-plugin@3.3.3
  → proxy-agent@8.0.1 → pac-proxy-agent@9.0.1
  → get-uri@8.0.0 → basic-ftp@5.3.1

markdown-link-check@3.15.0
  → proxy-agent@8.0.2 → pac-proxy-agent@9.1.0
  → get-uri@8.0.1 → basic-ftp@5.3.1

markdown-link-check@3.15.0 → link-check@5.6.0
  → proxy-agent@8.0.2 → pac-proxy-agent@9.1.0
  → get-uri@8.0.1 → basic-ftp@5.3.1
```

The installed `get-uri` FTP adapter imports `Client`, constructs `new Client()`,
and invokes `access({host,port,user,password,...opts})`, `lastMod(filepath)`,
`list(dirname(filepath))` (using entry `name`/`modifiedAt`),
`downloadTo(stream,filepath)` and `close()`. This includes the directory-listing
parser exposed by the remaining advisories; it is not just an unused declared
package in the source tooling graph. These are tooling/PAC URI paths, not
plugin-owned Langfuse HTTP operations.

At review time, latest `get-uri@8.0.1` still requires `basic-ftp:^5.3.1`;
latest `pac-proxy-agent@9.1.0` exactly pins `get-uri:8.0.1`. Latest
`markdown-link-check@3.15.0` and `link-check@5.6.0` retain `proxy-agent:^8.0.2`.
Thus no current compatible caller update removes FTP 5. The available fixed
FTP release is 6.2.6, outside those ranges. Do not force FTP 6 beneath a caller
that declares FTP 5. Upstream caller fixes, removal/replacement of a root tool,
or an explicitly evaluated major/override are separate maintainer decisions.

### Cookie chain resolved through a maintained caller

The latest maintained `react-use@17.6.1` patch updates its own cookie dependency
from `js-cookie:^2.2.1` to `^3.0.0`. All three pinned Grafana callers already
permit `react-use:^17.6.0`; targeted `npm update react-use` therefore selects
the supported caller patch and fixed `js-cookie@3.0.8`. No js-cookie 3 override
was forced under a caller declaring version 2. The `useCookie` implementation
uses `Cookies.get(cookieName)`, `Cookies.set(cookieName,newValue,options)` and
`Cookies.remove(cookieName)`; no unsupported private cookie APIs are involved.
The source lock's cookie/react-use high findings are cleared. This does not
update the independently installed Grafana host's own libraries.

## Remaining moderate/low categories

All seven remaining npm high package chains lead to FTP: basic-ftp, get-uri,
pac-proxy-agent, proxy-agent, link-check, markdown-link-check and
@grafana/sign-plugin. Moderate findings remain in Grafana-host moment/router
chains and Jest/glob/minimatch and lint/parser toolchains. Low findings remain
in deepmerge/fork-ts-checker and KaTeX/Markdown math dependencies (including
Markdown-lint caller chains). Do not reinterpret npm's suggested major
upgrades or downgrades as compatible fixes. Rerun both npm audit and the exact
source-enabled official validator after integration; advisory data can change.

## Reachability and validation

Production webpack before and after this dependency change has identical
85,816-byte `module.js` assets; the after gzip size is 22,018 bytes (level 9).
Both builds have zero errors/warnings. The only included `node_modules` module
is `grafana-public-path.js`; Grafana and React remain host-provided externals.
Tooling findings nevertheless affect the source/release supply chain and must
not be dismissed just because they are not bundled browser code.

Passed after a clean install: formatting, lint, TypeScript, all **408 Jest
tests**, HTTP fixture/smoke tests, release-tool tests, production build, local
plugin/archive validation, packaging, secret scan, Markdown checks, link checks
and repository validation. No signing, pushing, production host actions or
real-credential reads were performed. Container E2E remains parent-owned.

A source-enabled official validator scan must use the exact candidate source.
The validator's GitHub archive/tree/SHA handling can clone a default branch or
fail a `--branch <SHA>` clone and then silently skip source-dependent checks.
A skipped scan is **not a pass**. Parent verified a loopback-served exact
`git archive` ZIP as the valid source-input path and owns the final rerun.
The preceding exact-source OSV run reported basic-ftp, fast-uri, js-yaml,
markdown-it, nanoid, smol-toml, source-map-js and undici; all except basic-ftp
have now been updated to versions outside the reported vulnerable ranges.
Only npm's after-result has been rerun in this worker; do not label the final
source-aware OSV result passing before parent executes it.

## Subsequent authorized FTP-bounce hardening override

After primary-source review, the parent explicitly approved only this narrow
exception to the prior no-major/override boundary:

```json
{
  "overrides": {
    "get-uri": {
      "basic-ftp": "6.2.6"
    }
  }
}
```

This is scoped to basic-ftp beneath get-uri, pinned to one reviewed version;
it is not a blanket override of unrelated consumers. `npm ls` confirms both
get-uri 8.0.0 and 8.0.1 resolve basic-ftp 6.2.6 under all three tooling chains.
No get-uri caller version, direct Grafana/React/SDK version or Node floor changed.
The 5.3.1 and 6.2.6 basic-ftp engine declarations both accept Node `>=10`.

The upstream [basic-ftp 6.0.0 release notes](https://github.com/patrickjuchli/basic-ftp/releases/tag/v6.0.0)
identify the breaking change: separate data-transfer hosts are rejected by
default to protect against FTP-bounce attacks. The upstream opt-in is
`allowSeparateTransferHost: true` on Client construction. This repository does
**not** enable it. The get-uri APIs listed above remain present. The behavioral
tightening is intentional: a server cannot redirect the client to a different
data host. In 6.2.6, distinct loopback addresses are considered compatible for
negotiation, but the actual connection is always pinned to the control-host
address. Other incompatible host pairs are rejected. An earlier version could
connect directly to the advertised different loopback host.

### Real loopback compatibility evidence

`scripts/ftp-compatibility.test.mjs` uses only Node's net/http-independent local
TCP APIs and the existing get-uri dependency. No FTP server dependency, external
host, real account or new secret is involved. Ephemeral listeners bind only
127.0.0.1 and 127.0.0.2. A tiny FTP control fixture rejects EPSV to exercise PASV
host handling explicitly.

- Before the override: normal same-host FTP retrieval passed, but the security
  test failed because get-uri successfully connected to the advertised second
  loopback host and returned its synthetic payload.
- After the override: normal get-uri login/MDTM/PASV/RETR retrieval still returns
  the exact synthetic payload.
- With a second advertised loopback host: both a trusted control-host listener
  and an alternate-host listener exist on the advertised port, offering distinct
  payloads. Real get-uri completes successfully using only the trusted
  control-host payload; the alternate host receives **zero connections**. This
  proves host pinning, rather than treating a closed port as proof of security.
  The child must finish without a timeout; an unrelated error or hang is not
  accepted as a security pass.

Both cases execute real get-uri in a bounded child with
`--unhandled-rejections=strict`. They require exit zero and the expected trusted
payload, without suppressing rejections or enabling separate-host opt-out.
Get-uri attaches no rejection handler to its asynchronous `downloadTo` promise;
a genuinely incompatible FTP setup may therefore fail its tooling process. The
loopback test does not claim that failure mode is user-friendly or hide it.

Both tests are included in `npm run test:release-tools`, so ordinary CI and the
unsigned release workflow retain the gate. All existing link/Markdown/tooling,
type/unit/build/package checks are rerun after clean installation.

### Current audit and removal condition

After this override, npm audit reports **29 findings: zero high, zero critical,
23 moderate and 6 low**. The previous seven high FTP caller-chain findings are
cleared. Moderate/low host/tooling findings listed earlier remain; this is not a
clean audit or a waiver of the parent-owned exact-source OSV/validator rerun.

Remove this override once maintained get-uri releases natively declare a fixed
basic-ftp 6-or-newer range **and every installed caller chain can resolve those
releases compatibly**. Update through those supported caller ranges, retain the
loopback tests, then rerun clean install, link/tool checks, npm audit and the
exact-source official validator before removing the exception. Do not relax
transfer-host validation to make an unsupported remote FTP setup work.

## Integration verification

After a fresh integration install, all 408 Jest tests, 9 fixture tests and
5 release-tool tests pass, along with types, lint, formatting, repository,
Markdown, link, secret, build and local archive checks. The FTP subprocess
checks wait for `close`, so stdout/stderr are fully drained before assertions.

The integrator reran official Grafana plugin validator 0.53.6 against the
packaged plugin and an exact committed source ZIP. Self-checks confirmed the
ZIP was fetched and its lockfile was actually scanned. There are no source-map
mismatches or high-severity OSV findings. The remaining results are the expected
unsigned-plugin warning and the unregistered `lihorhub` publisher warning/error
(`organization not found`). This is not an overall passing catalog validation
or permission to sign/publish. The 23 moderate and 6 low npm findings remain.

Browser compatibility results belong to the PR's real Grafana matrix; local
checks and source-aware validation do not replace browser or clean-install
acceptance. The existing Minikube installation has not been replaced by this
integrated feature branch.

## Signing-tool v4 migration

`@grafana/sign-plugin` v4 replaces its proxy-agent dependency with Node's native
proxy support. Its upstream migration guide requires Node 24.15.0 or later;
this repository now selects Node 24 in `.nvmrc` and requires
`>=24.15.0 <25` in `package.json`. CI and API-compatibility jobs read `.nvmrc`
rather than maintaining separate Node-major settings. This supersedes the
historical Node 22 development baseline above, not the Grafana or Langfuse
runtime requirements.

Removing the signing tool's proxy-agent chain also removes the root-hoisted
`get-uri` package. The link-checking tools still contain two real proxy chains:
`markdown-link-check → proxy-agent → pac-proxy-agent → get-uri` and
`link-check → proxy-agent → pac-proxy-agent → get-uri`. The FTP regression tests
resolve each adapter through its actual caller with `createRequire`, so the
suite no longer depends on npm hoisting. Both same-host transfers and rejection
of an advertised alternate data host are tested for each chain. Missing adapters
fail the tests; no security test is skipped and no obsolete dependency is
reintroduced solely for testing. The exact `basic-ftp: 6.2.6` override remains.

Signing, credential use, release publication and catalog submission remain
separate privileged actions. Toolchain migration does not authorize any of them.

## 2026-11-29 scoped remediation and residual triage

Baseline: fresh `origin/main` at `7f70f74`, independent of open development-stack
and workflow-pinning PRs. Neither other PR's source nor tests are incorporated.
No open dependency-update PR duplicates these resolutions. Node remains
`>=24.15.0 <25`; Grafana, React, Langfuse SDK and plugin version/floor are unchanged.
No user-visible query behavior changes, so no changelog entry is added.

### Audit results, not an exposure score

Fresh `npm audit --json` and `npm audit --omit=dev --json` were run against both
lockfiles. Both after-commands still exit **1**, intentionally: unresolved
advisories are not suppressed. Counts include affected parents, not independent
root vulnerabilities or demonstrated exploitable paths.

| Audit                                 | Before                         | After                 |
| ------------------------------------- | ------------------------------ | --------------------- |
| Full                                  | 30 entries: 26 moderate, 4 low | 4 entries: 4 moderate |
| Omit development dependencies         | 8 entries: 8 moderate          | 4 entries: 4 moderate |
| Unique advisory IDs across full graph | 6                              | 2                     |

Both before/after have zero high and critical findings. Four advisory IDs are
removed from this source graph:

- [GHSA-3g3m-2fjr-6pw4](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4):
  glob cancellation bypass, previously 13.0.6 and nested 10.5.0.
- [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249):
  minimatch globparts amplification, previously 10.2.6 and nested 9.0.9.
- [GHSA-238p-pmpm-9mq7](https://github.com/advisories/GHSA-238p-pmpm-9mq7):
  inherited KaTeX trust settings, previously 0.16.47. Exploitation requires
  pre-existing prototype pollution plus unsanitized use of rendered HTML.
- [GHSA-6jcc-5g8w-32mx](https://github.com/advisories/GHSA-6jcc-5g8w-32mx):
  inherited built-in corruption in i18next. The flagged instance was the unused
  19.9.2 dependency under i18next-pseudo, **not** the already-fixed root 26.7.2.

### Narrow exceptions and compatibility evidence

Maintained callers were checked first. Latest Jest 30.5.2 still requests glob
13; babel-plugin-istanbul 8.0.0 requests test-exclude 7 (glob 10/minimatch 10).
Even test-exclude 8 still requests affected glob 13/minimatch 10. Latest
micromark-extension-math 3.1.0 still requests KaTeX 0.16. Latest
`@grafana/i18n` and `@grafana/ui` 13.3.2 retain the pseudo/router chains.
A Grafana patch does not resolve these advisories and is not included.

All overrides are consumer-scoped, explicit in `package.json`, and covered by
`scripts/dependency-security.test.mjs`, now included in `test:release-tools`
(and therefore ordinary CI and the unsigned release workflow):

- **Direct glob 14.0.6**, shared only with overrides under `@jest/reporters`,
  `jest-config`, `jest-runtime`, and `test-exclude`. Glob 14 uses the new
  nonrecursive minimatch engine and path-scurry 3. These consumers use named
  `glob()` Promise and `glob.sync()` APIs, not old callbacks, CLI flags or
  private walker internals. Tests resolve through every actual caller and cover
  braces, ignores, dot paths, absolute paths, cancellation, and sync/async parity.
  Glob 14 also changes UNC/extglob normalization; this is not a universal
  drop-in claim. Repository patterns and real consumer paths are tested.
- **Minimatch 11.0.9 only under test-exclude**. Other old minimatch 3 callers
  remain on their own API family, outside the reported >=7 affected range.
  Version 11 removes regex-oriented internals such as `makeRe`/`regexp` and
  changes matcher representation; test-exclude only calls the named
  `minimatch(path, pattern, {dot:true})` function. Tests exercise real
  `shouldInstrument`, include/exclude/negation, extension, outside-directory,
  and sync/async instrumentation discovery semantics. Glob 14 natively requests
  minimatch 11; no incompatible global minimatch replacement is imposed.
- **KaTeX 0.18.2 only under micromark-extension-math**, the first fixed release.
  The unchanged consumer uses only `renderToString(value, { ...options,
displayMode })`. Tests cover its real micromark inline/display serialization
  and rejection of inherited trust. KaTeX 0.18 prefixes internal CSS classes;
  Markdown linting does not apply custom CSS or allowlists to that output.
  Its 0.18.11 release is deprecated for accidental breaking changes and is not
  selected; there is no reason to upgrade the CLI/commander chain just for this fix.
- **i18next 26.7.2 only under i18next-pseudo**. This is not a forced migration of
  a working i18next 19 application: the pseudo package's shipped CJS/ESM runtime
  imports only its own utilities, not i18next. Grafana's existing i18n package
  already registers that same pseudo postprocessor on its own i18next 26
  instance. Tests require the pseudo chain to resolve the existing fixed
  i18next copy and exercise registration, translation, wrapping, and disabling
  using Grafana's pseudo-locale pattern. The redundant vulnerable 19 distribution
  is removed; no Grafana-host library is patched by this source override.

The first tests were run before dependency changes: the version gate, all five
consumer cancellation cases, inherited trust, and nested i18next resolution
failed. The five normal glob API cases and instrumentation semantics passed.
All **14 cases pass** after remediation. Security assertions use a tiny local
fixture and bounded waits, not uncontrolled pattern bombs or external hosts.
The version gate checks every installed lock instance for reviewed fixes; it
is **not** a live audit or a guarantee against future advisories.

The existing `get-uri → basic-ftp 6.2.6` override is unchanged. All real-loopback
FTP pinning/normal-transfer tests remain required; no separate-host opt-out is
introduced. Remove each new override only after every maintained caller natively
supports a fixed version and the same consumer/security tests pass without it.

Lock resolution used npm 10.9.8 (the declared package-manager version). npm
retained two stale nested entries despite the new scoped overrides; those stale
entries were invalidated before npm resolved again, and an orphan minimatch 9
entry was removed after npm marked it extraneous. No version/integrity values
were substituted by hand. A fresh `npm ci --ignore-scripts` installs only the
fixed graph, targeted `npm ls` has no invalid dependencies, and a subsequent
npm 10.9.8 lock-only install leaves the lock byte-identical. No force-audit fix
or audit exclusion is used.

### Residual blocker: host-SDK React Router 6

The four affected package entries are `react-router`,
`react-router-dom-v5-compat`, `@grafana/ui`, and `@grafana/runtime`.
The actual affected instance is
`react-router-dom-v5-compat/node_modules/react-router@6.30.6`. The current
compatibility package exactly pins router 6.30.6 and has no supported fixed
6.x release. Its adapter is for v5/v6 bridging, not router 7. No override to
7.18+ or SDK downgrade is justified by these tests.

Existing upstream advisories (no new public vulnerability issue filed):

- [GHSA-wrjc-x8rr-h8h6](https://github.com/advisories/GHSA-wrjc-x8rr-h8h6):
  attacker-supplied paths can cause unexpected external navigation through
  Link/useNavigate. The plugin does not use these router APIs for untrusted
  paths; plugin-owned Langfuse links retain URL/identifier validation tests.
- [GHSA-337j-9hxr-rhxg](https://github.com/advisories/GHSA-337j-9hxr-rhxg):
  constructor injection through SSR error hydration, requiring specific
  application code allowing attacker input to overwrite SSR errors. Upstream
  excludes Declarative Mode; this frontend-only plugin performs no manual SSR
  or error hydration. This is not a demonstrated frontend SSR vulnerability.

**Disposition:** unresolved source dependency and independently host-dependent
risk, not a waiver or clean security bill. Maintainer must re-review by
**2026-12-29**, at every dependency update, and before any release (whichever
comes first). Track supported fixes in the existing upstream advisories/SDK
releases. Require a supported fixed compatibility package/host release, or an
approved separately designed migration; do not silently replace major router
APIs. Deployers should keep Grafana patched and restrict untrusted navigation
inputs in host applications. A source lock change cannot patch an installed
Grafana host.

### Current candidate verification and artifact boundary

Fresh local Node 24.18.0 checks passed: clean install, TypeScript, lint (zero
errors; 16 existing deprecation warnings), formatting, 471 Jest tests,
23 release/dependency/FTP tests, 10 fixture tests, 17 upstream-maintenance tests,
2 checkpoint-safety tests, repository/Markdown/link checks, secret scanning,
production build, local validation, and unsigned packaging.
Independent Python ZIP inspection checked all 20 members against exact `dist`
bytes, CRCs, one plugin root, version/floor, and SHA1/SHA256 sidecars.

Webpack profiling reports zero errors/warnings. The only included dependency
module is `grafana-public-path.js`; Grafana/data/ui/runtime, React and RxJS remain
externals. The new i18next/KaTeX/glob/minimatch copies are not bundled. The local
before/after `module.js` is byte-identical (85,935 bytes, gzip-9 21,950 bytes):
`711e105a10e6813c7eefd7834bdb74ef363e96d7087062331d6f19a898bcdc79`.
Npm's production classification does not prove shipped browser exposure; tooling
exposure still matters independently.

Historical real-Langfuse/checkpoint and archive verification remains historical.
This changed source/lock and newly packaged artifact must not inherit an earlier
exact-artifact claim merely because versions or the module hash match. No real
Langfuse host was contacted and no full Langfuse stack was reprovisioned for
this tooling-only change. The PR's final-head Grafana E2E matrix and auxiliary
checks are the required new candidate evidence; local checks do not replace
them. No signing, tags, publication, release, merge, or protection changes are
authorized by this remediation.

## 2026-12-29 catalog submission remediation

Grafana's automated check rejected the 0.2.2 submission because its lockfile
contained two critical and twelve high severity advisories. All affected
packages are test, lint or build tools. None are bundled in the plugin archive.

| Package          | Before | After   | How                                         |
| ---------------- | ------ | ------- | ------------------------------------------- |
| cross-spawn      | 7.0.6  | 7.1.2   | Update within the declared range            |
| websocket-driver | 0.7.5  | 0.8.3   | Update within the declared range            |
| DOMPurify        | 3.4.18 | 3.5.2   | Update within the declared range            |
| PapaParse        | 5.5.3  | 5.7.2   | Update within the declared range            |
| parse5           | 7.3.0  | 8.1.1   | Override scoped to `jest-environment-jsdom` |
| domutils         | 3.2.2  | removed | `markdown-link-check` replaced (see below)  |

- The latest `jest-environment-jsdom` still requires jsdom 26 and parse5 7. The
  parse5 8 override is covered by a jsdom parsing and serialization test and by
  the whole Jest suite. Remove it when Jest supports a fixed parse5 natively.
- `markdown-link-check` depends on `cheerio`, whose latest release needs
  domutils 3 and does not work with the fixed version 4. It is replaced by
  `scripts/check-links.mjs`, which uses the same `link-check` HTTP checker with
  `markdown-it`. Both were already in the lockfile.

`npm audit` still reports `react-router` 6 through `@grafana/ui`, now with high
severity advisories. The disposition of the
[host-SDK React Router blocker](#residual-blocker-host-sdk-react-router-6) is
unchanged: the plugin does not bundle it, and it can only be fixed upstream.
