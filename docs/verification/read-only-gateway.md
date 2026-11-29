# Optional read-only gateway verification

## Scope

This is synthetic evidence for the optional companion in
[ADR-0005](../adr/0005-optional-read-only-gateway.md), not a new real-Langfuse
checkpoint, production deployment, penetration test or field-privacy claim.
The frontend/client and dependency locks were not modified. See the
[operator guide](../maintainers/read-only-gateway.md) for the required independent
credential migration, ingress transport and network-bypass controls.

## Adversarial gate

`npm run test:gateway` runs 21 native Node tests with generated synthetic
credentials and disposable loopback recorders. Tests were written before the
implementation; startup/debug-configuration regressions were also observed red
before their fixes. Coverage includes:

- Missing/wrong/duplicate auth; denied methods, bodies, upgrades and tunnels;
  raw traversal, encoded/ambiguous paths, absolute targets and wildcard paths:
  **zero upstream requests**.
- Typed four-endpoint requests, all observation groups/types, score filter keys,
  three metric views/grouping/histogram configuration, fixed application subpath,
  canonical query keys and exact opaque cursor preservation.
- Unknown/duplicate/encoded keys, malformed types/encodings, incoming/canonical
  URL caps, header caps and unsafe startup origins/debug/TLS settings.
- Redirect statuses with **zero redirect-target contacts**; independent upstream
  auth, discarded ingress headers and sanitized error/response headers.
- Invalid JSON/UTF-8/content type/compression, malformed upstream headers,
  oversized responses, excessive page rows and raw/JSON-escaped credential
  reflections.
- Deadlines and client disconnects abort upstream HTTP/socket work; outstanding
  OS DNS work retains its own eight-lookup budget until actual resolver completion
  (an observed-red regression before the bound). Saturation has no upstream
  queue; backpressured output retains its slot; connection caps and incomplete
  header expiry have no upstream side effects.
- A real CLI subprocess produces **no request/error/credential logs**.

These are policy/regression tests, not a universal proof against arbitrary
encodings, arbitrary host instrumentation or every deployment topology.

## Native Grafana gate

The native gate ran on gateway candidate `70402b03b7d9350069b96644ab2109b6c9fe94a6`.
The subsequent non-rewriting merge of latest main (including PR #77) retained the
identical companion and frontend module hashes below. That native evidence is
reused; the integrated full suite and final-head CI were rerun.

A disposable Grafana **13.3.2** installed the built plugin ZIP and reached the
existing synthetic Langfuse fixture through the real companion. Both containers
ran non-root on an owned internal network, with no published ports; loopback TCP
relays handled this host's container networking constraints. Only the companion's
explicit private bridge interface was reachable by Grafana. No firewall policy
was weakened, no real Langfuse was contacted, and no service was enabled.

Pinned image references:

- Grafana: `docker.io/grafana/grafana@sha256:1b8b4d34bde1e7c95dd639523a0dab6481f4d4e4b9727022c66f28cf3c708060`
- Synthetic fixture runtime: `docker.io/node@sha256:12f54cafa58d0e96554ae05871e29663ff7241836377dc9a7916449b8adb062c`
- Companion/test host: Node **24.18.0**.

Grafana stored only the independent ingress pair. Native **Save & Test** passed
with exactly two authenticated upstream GETs: projects, then observations with
`fields=core`, `limit=1` and an exact **3,600-second** interval. An authenticated
POST to the disposable data source's ingestion path through Grafana returned
**403**, with **zero additional fixture contacts**. No real mutation was attempted.

Process-side comparisons of browser response bodies and service logs found no
generated passwords/authentication material. Browser requests had no Authorization
headers and no direct upstream requests. No HAR, screenshots, traces, video, raw
body captures, cookies or credentials were retained.

The installed module equaled the build byte-for-byte:

- Module SHA-256: `711e105a10e6813c7eefd7834bdb74ef363e96d7087062331d6f19a898bcdc79`.
- Companion SHA-256: `9c29ebe6b1606c6ef81ce42bcc588dcd5ea978eda6173d4930c15504600557b6`.

Owned containers, network, anonymous data volumes, listeners, relays and private
configuration were removed. Only sanitized evidence and the credential-free
verification harness remain outside the repository; existing image/tool caches
and other worktrees/resources were preserved.

## Repository gates

Local formatting, lint, types, **501 unit tests / 30 suites**, 23 release/FTP/
dependency-tool tests, 10 fixture tests, 17 offline upstream-tool tests, two
checkpoint-safety tests, five Compose
configuration tests, 21 companion tests, 45 updater-isolation tests, secret scan, repository/Markdown/link
checks, build, plugin validation and packaging passed. The PR records the exact
final-head CI run and its six Grafana host checks separately. Those existing CI
host tests exercise normal plugin compatibility; the native companion integration
above covers Grafana 13.3.2 only.
