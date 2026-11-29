# Optional external read-only gateway

This is an **optional, deployer-controlled companion**, not a plugin backend or
part of the plugin ZIP. Nothing starts it during plugin installation, normal
Compose startup, or CI deployment. CI starts only disposable loopback fixtures.
See [ADR-0005](../adr/0005-optional-read-only-gateway.md). The frontend and its
read-only client remain unchanged.

Grafana's generic data proxy is not a method firewall. Where independently
restricted upstream credentials are insufficient, this companion enforces four
exact GET paths before attaching a separate upstream credential pair. It is not
a universal Grafana SSRF defense, customer identity system, field-level privacy
filter, Langfuse quota controller or production security certification.

## Deployment prerequisites

- Use a reviewed repository commit and Node.js 24.15.0 or newer within 24.x.
  The standalone script uses only Node built-ins and adds no dependencies.
- Run under a dedicated **non-root** OS identity, with restricted process/file
  access. This repository installs no persistent service, process manager,
  container, public listener or production infrastructure for you.
- Enforce actual network policy: Grafana must reach Langfuse only through the
  companion, not through an alternative direct route/data source. Remove the old
  upstream credentials from Grafana. Merely changing the displayed URL or hiding
  editor controls does not enforce this routing.
- Default ingress is HTTP on loopback. For traffic crossing a machine/trust seam,
  use an independently managed TLS front end on the same trusted host, with only
  that front end able to reach the companion. Do not put Basic Auth on a shared
  plaintext network. An explicit private IPv4 bind is available for a deliberately
  isolated bridge; it is not an assertion that a LAN is trustworthy.
- Operators remain responsible for host patching, rate limits, process memory
  budgets, TLS/private CA trust, OS sandboxing and safe Grafana/front-end logs.
  Do not log query URLs, bodies, authentication or private configuration.

## Private configuration

Create a mode-0700 directory **outside the checkout**, owned by the service user.
Use a secure editor/secret injector to create a mode-0600 environment file. Never
put credential values in source, chat, shell arguments, shell tracing or logs.
Do not use default/reused ingress credentials or paste a password into a username
field; all four credential components must be distinct. These are the configuration names,
not a credential-bearing sample:

| Environment name              | Contract                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GATEWAY_UPSTREAM_URL`        | Required fixed HTTPS origin with optional canonical application subpath; no userinfo, query, fragment, backslash, encoded path, empty/dot path segments; at most 2,048 characters |
| `GATEWAY_UPSTREAM_USER`       | Required Langfuse public key; printable ASCII, no colon, 1–128 characters                                                                                                         |
| `GATEWAY_UPSTREAM_PASSWORD`   | Required Langfuse secret; printable non-space ASCII, 32–512 characters                                                                                                            |
| `GATEWAY_INGRESS_USER`        | Required independent gateway username, different from upstream user; same username character limits                                                                               |
| `GATEWAY_INGRESS_PASSWORD`    | Required independently generated gateway password, different from upstream secret; same password character limits                                                                 |
| `GATEWAY_LISTEN_HOST`         | Default `127.0.0.1`; `::1` or an explicit RFC1918 IPv4 interface allowed; wildcard, DNS and public binds rejected                                                                 |
| `GATEWAY_LISTEN_PORT`         | Default 4810; integer 1–65,535                                                                                                                                                    |
| `GATEWAY_TIMEOUT_MS`          | Default 30,000; integer 100–30,000; applies until response finishes, not merely until headers arrive                                                                              |
| `GATEWAY_ALLOW_LOOPBACK_HTTP` | Default disabled; only literal `true` permits an HTTP upstream on literal `127.0.0.1` or `[::1]` for disposable synthetic testing, never a DNS name or LAN host                   |

Start explicitly in the foreground, without passing credentials as arguments:

```sh
node --env-file=/path/to/private/gateway.env scripts/read-only-gateway.mjs
```

No request/debug logs are produced. Startup refuses `NODE_DEBUG`,
`NODE_DEBUG_NATIVE` and disabled TLS verification; do not enable other runtime or
front-end tracing that could capture credentials. Startup errors are fixed
messages without configuration values. There is no unauthenticated health route; a missing ingress
credential returns 401. Upstream TLS certificate verification remains enabled;
configure a trusted CA rather than disabling verification. A configured upstream
is trusted as a destination, not trusted to return well-formed or safe responses.

## Migrate a data source deliberately

1. Provision the companion and its independently enforced routing/TLS policy
   separately. Verify it first against disposable synthetic data; this command
   alone is not a deployment or authorization guarantee.
2. Remove/reset the previous Langfuse key pair from Grafana's data source secure
   settings. Check other data sources/provisioning files for retained upstream
   access. Do not leave a parallel direct data source with the old pair.
3. Set the existing Langfuse data source URL to the companion/TLS-front-end root,
   not an `/api/public` path. The plugin adds the fixed endpoint paths.
4. Enter **gateway ingress username** in the UI's existing “Langfuse public key”
   field and **gateway ingress password** in “Langfuse secret key”. Grafana stores
   the password in `secureJsonData.basicAuthPassword`. Do not put the upstream
   Langfuse pair in Grafana or browser code.
5. Save & Test must return the real project and the bounded core observation
   probe. Run a small metrics/observation/score query and verify expected types.
   An optional Langfuse UI link still points to the actual application UI, not
   this companion; its separate browser access/authentication is operator policy.
6. Validate direct bypass is impossible from the Grafana execution environment
   using your actual network controls. With a disposable upstream recorder,
   verify unauthenticated/disallowed requests produce **zero** upstream contacts.
   `npm run test:gateway` provides the local adversarial fixture checks, but cannot
   prove production routing. Never test mutations against a real Langfuse project.

Rollback/reconfiguration is an operator decision: stopping the companion denies
its reads; it must not silently fall back to upstream keys/routes. Credential
replacement requires a deliberate restart and independent Grafana update; this
work does not rotate existing credentials.

## Exact supported wire format

This allowlist follows current `grafanaHttpClient`, observation/score request
builders and metrics/discovery definitions, not every Langfuse endpoint:

| GET path                      | Query policy                                                                                                                                                                                                                                                                      |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/api/public/projects`        | No query                                                                                                                                                                                                                                                                          |
| `/api/public/v2/metrics`      | Exactly one `query` JSON object; recognized top-level Metrics keys, supported view, metrics array, typed optional dimensions/filters/order/time grouping, required increasing UTC millisecond timestamp bounds and `config.row_limit` 1–1,000; optional bins 1–100                |
| `/api/public/v2/observations` | `fields` (core required, known unique groups), `limit` 1–1,000, increasing `fromStartTime`/`toStartTime`, optional JSON object-array `filter` and nonempty opaque `cursor`                                                                                                        |
| `/api/public/v3/scores`       | `limit` 1–100, increasing `fromTimestamp`/`toTimestamp`, optional opaque `cursor`, known `fields`, finite `valueMin`/`valueMax`, and current string filters: id/name/source/dataType/environment/configId/queueId/authorUserId/traceId/observationId/sessionId/experimentId/value |

Time bounds use the plugin's canonical UTC form including milliseconds and `Z`.
Duplicate keys (even differently encoded), unknown keys, malformed encoding/types,
raw path alternates/traversal, bodies, overrides, tunnels, upgrades and all
non-GET methods are rejected. A cursor is decoded once and re-encoded without
trimming or interpreting its value. Structured filter internals and metric domain
validity remain Langfuse's responsibility; this is not a new generic transport.

## Bounds, response handling and limits

Both incoming and canonical forwarded targets (including upstream subpath) are
limited to **16 KiB**, and request/upstream headers to **8 KiB**. Eight reads may
be active, including backpressured output; excess reads receive 503 without an
upstream queue. At most eight OS DNS lookups may remain outstanding, including
those whose HTTP requests already timed out: OS name resolution itself cannot be
reliably canceled, so new reads receive 503 until that work actually completes.
The listener permits at most 64 connections, with bounded inbound
header/request completion and a maximum 30-second read/output deadline. A client
disconnect or deadline destroys its upstream HTTP request/socket; any outstanding
OS name resolution retains its separate budget until completion. There are no
retries.

Only UTF-8, uncompressed `application/json` successful responses with a root data
array of objects are returned. The response cap is **8 MiB**, and paginated rows
must not exceed the requested limit. Data is buffered within these limits before
success, not partially streamed and then labeled complete. Large IO/metadata must
be narrowed; limit failures are errors, not silently truncated successes. JSON
parsing/serialization also uses memory, so byte caps are not process RSS limits.

Every redirect is blocked; neither Location nor upstream credentials can be sent
to a redirect target. Incoming authentication/Host/cookies/arbitrary headers are
never forwarded. Upstream errors, cookies, challenges, hop-by-hop and arbitrary
headers are not relayed. A bounded numeric Retry-After may be returned for 429.
Errors use fixed text; ordinary status classes remain available to Grafana. Raw
and common encoded/JSON-escaped credential reflections are rejected, but no
pattern check proves absence of arbitrary encodings or sensitive business fields.
Allowed result data can include IO/metadata: control data-source access and select
those groups deliberately. A compromised authorized ingress client can still
read all data allowed by these four endpoints.

Direct loopback tests are not evidence of Grafana integration, real Langfuse
compatibility, external penetration testing or a production deployment. Record
those gates separately, tied to the exact tested commit and configuration.
