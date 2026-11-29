# ADR-0005: An optional external read-only gateway

Status: Accepted seam selection by the maintainer in the implementation session;
implementation and verification remain subject to review. ADR-0004 records the
independent updater isolation merged in PR #77.

Grafana's generic authenticated data proxy does not enforce the frontend's
read-only interface (ADR-0001 and the approved specification). Deployers needing
an enforced method/path policy may run a **separate, optional gateway**. We choose
this deployment seam rather than a plugin backend: the plugin, packaging and
read-only client remain unchanged; the gateway is never started by normal
Compose, plugin installation or deployment jobs. CI starts only disposable test
fixtures.

The gateway accepts independent ingress Basic Auth and holds a different
Langfuse credential pair. Configure the existing data source with the gateway
URL and ingress pair, not Langfuse credentials. The fixed operator-configured
HTTPS upstream may include a canonical application subpath; HTTP requires an
explicit synthetic-loopback exception. No request can choose the upstream.
Operators must enforce routing that prevents direct bypass and protect ingress
with loopback/trusted local transport or an independently configured TLS gateway.
Software alone cannot enforce that deployment policy.

## Interface and policy

A standalone Node built-in HTTP module exposes only these exact GET paths:

- `/api/public/projects`: no query parameters.
- `/api/public/v2/metrics`: one `query` JSON object, with the documented Metrics
  top-level keys and typed time bounds/configuration.
- `/api/public/v2/observations`: `fields`, `limit`, `cursor`, `fromStartTime`,
  `toStartTime`, `filter` (the current runner and Save & Test wire format).
- `/api/public/v3/scores`: the current runner's documented string filters,
  `fields`, finite numeric bounds, `limit`, `cursor`, and timestamp bounds.

Reject duplicate/unknown parameters, malformed percent encoding, invalid types,
and oversized URLs. Decode values once and serialize query keys canonically;
opaque cursor values are not parsed, trimmed or rewritten. This is a deliberate
plugin-wire-format allowlist, not a general Langfuse API implementation. JSON
filter internals remain upstream's domain validation responsibility, not a new
SQL/endpoint/transport capability.

Authenticate in constant time before forwarding. Check raw paths before URL
normalization; reject non-origin-form targets, alternate encodings, traversal,
method overrides, request bodies, upgrades and every method except GET. Construct
upstream headers afresh; never forward incoming Host, cookies, authentication or
arbitrary headers. Never follow redirects. Return only bounded JSON data arrays
on success, a narrow safe response header set and fixed errors otherwise; never
relay upstream error text, cookies, authentication challenges or Location.

Budgets: 16 KiB request target, 8 KiB request/upstream headers, 8 MiB successful
response, eight active reads, 64 client connections, five-second inbound header
completion and at most 30 seconds end-to-end per read (operators may lower it).
Keep concurrency occupied until output completes/closes; disconnects/deadlines
abort upstream HTTP/socket work. Outstanding OS DNS work keeps a separate
eight-lookup budget until resolver completion, since it cannot reliably be
canceled. No unbounded request queue, decompression, retries, streaming
or raw request/response/debug logs. Configuration errors are fixed and sanitized.

## Consequences and limits

Large IO/metadata reads can hit explicit gateway limits and must be narrowed;
these limits are not silently truncated successes. The gateway does not grant
field-level privacy, constrain all Grafana SSRF, authenticate customer identities,
prevent a compromised ingress client from reading allowed data, or remove
Langfuse's own query costs. It does not prove upstream credentials themselves
are read-only. Separate upstream credentials and deployer-controlled routing are
required; retaining upstream keys in Grafana defeats the intended isolation.

Adversarial loopback tests exercise the same HTTP interface used by deployers,
including zero-upstream-contact denial, raw paths, all four valid request types,
opaque cursors, redirects, header isolation, bounded/error responses, disconnects
and saturation. Synthetic Grafana integration, when run, is separate evidence;
direct tests never imply Grafana verification or live Langfuse compatibility.
