# Real Langfuse compatibility checkpoint — issue #2

## Result and boundary

The disposable local checkpoint passed on **2026-11-29** with real Langfuse
**4.88.0**, Grafana OSS **13.3.2**, and unsigned development plugin **0.2.1**.
No plugin incompatibility was found in the checked connection/probe path. This
is evidence for [#2](https://github.com/lihor-hub/langfuse-grafana-datasource/issues/2),
not production readiness, signing, publication, catalog approval or authorization
to deploy. It does not substitute for the independent Grafana E2E matrix.

The plugin source baseline is
`fe5ba9b2cb2c5559e561a93d7000baf7c3790d30` (main after PR #70). This checkpoint
changes only opt-in verification tooling, CI safety tests and documentation;
plugin runtime, adapter choice, queries, cancellation and partial-error behavior
are unchanged. The PR records its exact final verification HEAD and final-head
CI run. The verifier independently records that HEAD and both artifact hashes.

The installed ZIP is `lihorhub-langfuse-datasource-0.2.1.zip`:

| Artifact                      | SHA-256                                                            |
| ----------------------------- | ------------------------------------------------------------------ |
| ZIP                           | `5dbe29cb445098ab1b33f10cf3c3ba719c98a1189ec6fa7f77a65b53e2762880` |
| Browser-delivered `module.js` | `711e105a10e6813c7eefd7834bdb74ef363e96d7087062331d6f19a898bcdc79` |

The verifier compares the browser-delivered module with the ZIP member and
local build. This is an unsigned development installation explicitly allowed in
this disposable Grafana only; no signing key or release credential was used.

## Service provenance

The complete [image lock](../../tests/smoke/local-real-images.json) contains
immutable registry digests for all seven Linux amd64 images.

| Service             | Verified version/provenance                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Langfuse web/worker | 4.88.0; OCI labels identify upstream revision `9eea2e60a1222936d78a28a0f0b2cafe690fc2a5`; web health reports 4.88.0 |
| Grafana OSS         | 13.3.2; `/api/health` reports 13.3.2                                                                                |
| PostgreSQL          | 17.12                                                                                                               |
| Redis               | 7.4.12                                                                                                              |
| ClickHouse          | 26.3.62.3                                                                                                           |
| MinIO               | RELEASE.2026-11-23T00-10-37Z                                                                                        |

Langfuse is the upstream v4 implementation, not v3, a route stub, or this
repository's mock. The optional AI gateway was not needed. Infrastructure was
created only for this run, with generated credentials, unique resource names,
an internal network, and loopback-only host relays. No external account, public
exposure, paid service, or host firewall/sysctl weakening was involved.

## Sanitized observed results

| Check                                     | Observed result                                                                 |
| ----------------------------------------- | ------------------------------------------------------------------------------- |
| Unauthenticated real projects request     | HTTP 401                                                                        |
| Authenticated real projects request       | HTTP 200; synthetic project identified                                          |
| Native Grafana Save & test, empty project | Success; projects then Observations v2 through Grafana's proxy                  |
| Empty observation probe                   | HTTP 200; `data` array length 0                                                 |
| Setup-only synthetic ingestion            | Native OTLP JSON accepted; one span became available                            |
| Native Grafana Save & test after reload   | Success; no secret resubmission                                                 |
| Populated observation probe               | HTTP 200; `data` array length 1                                                 |
| Both observation requests                 | `fields=core`, `limit=1`, exact one-hour time bounds; no other query parameters |
| Direct-read smoke                         | Projects, bounded Observations v2 and bounded Metrics v2 passed                 |
| Saved secure field                        | `secureJsonFields.basicAuthPassword` is true; no returned secret                |
| Legitimate browser credential submission  | Exactly one secure-settings PUT                                                 |
| Browser Authorization headers             | 0                                                                               |
| Direct browser Langfuse requests          | 0                                                                               |
| Secret matches outside permitted save     | 0                                                                               |
| Owned service logs                        | All seven checked process-side; no generated-secret matches                     |

The browser audit checks settings responses, boot data, post-reload DOM/input
values, browser request/response headers and textual payloads, console output,
and page errors. Comparisons include raw and common encoded representations and
the encoded public/secret Basic Auth pair. Grafana's normal HttpOnly session
cookie is expected and never recorded in evidence. No HAR, screenshot, video,
trace, raw authentication headers, raw upstream responses or console dump is
retained or published. Only non-sensitive statuses, shapes, counts and hashes
are published.

V4's legacy trace-ingestion rejection was an expected **setup-only** difference:
its default `events_only` mode requires OTLP traces. The final seeder uses
`/api/public/otel/v1/traces`; it does not enable legacy writes. No ingestion or
other mutation method was added to the plugin. The real connection probes and
read-only HTTP adapter worked without changes. Real-upstream cancellation and
other Langfuse/Grafana version combinations are not claimed by this checkpoint.

## Reproduction and cleanup

Follow the [private, opt-in runbook](../maintainers/local-real-checkpoint.md).
It builds and installs the candidate ZIP, initializes only synthetic data,
executes the browser gates and direct smoke, and writes reviewed sanitized
evidence outside the checkout. Its safety helpers have hermetic CI coverage;
ordinary CI neither provisions this real stack nor receives real credentials.

After verification, stop the owned stack. Its volumes contain only disposable
synthetic fixtures and generated keys; they offer no customer-data or forensic
value once sanitized evidence has been preserved. They may be removed using the
ownership-checked destroy action after that assessment. Private generated keys
must stay restricted until their associated volumes are removed, then be deleted.
Cached public images may remain for future authorized tests. Never prune shared
Podman resources or touch unrelated containers.
