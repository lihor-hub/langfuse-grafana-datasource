# Disposable real Langfuse checkpoint

This opt-in Linux amd64 harness verifies a real Langfuse v4 deployment through
Grafana. It is not the synthetic Compose E2E suite and is not run in ordinary
CI. CI runs only its hermetic storage/redaction safety tests.

## Scope and prerequisites

Obtain authorization before provisioning services or pulling images. Use Podman,
Node/npm versions from this checkout, `unzip`, and a headless Playwright Chromium
installation. The host needs approximately 15 GiB of available memory for the
configured container limits and sufficient space for images and disposable data.
Do not reuse an existing Langfuse/Grafana deployment or its credentials.

The [image lock](../../tests/smoke/local-real-images.json) pins all seven services
by digest. Langfuse web and worker are **4.88.0**, upstream revision
`9eea2e60a1222936d78a28a0f0b2cafe690fc2a5`; Grafana OSS is **13.3.2**. Preparation
checks architecture, digests, and Langfuse version/revision labels. Verification
also checks the live Langfuse and Grafana health endpoint versions. This is not
an endorsement of these images for production deployment.

The topology adapts the
[upstream v4.88.0 Compose setup](https://github.com/langfuse/langfuse/blob/v4.88.0/docker-compose.yml):
PostgreSQL, Redis, ClickHouse, MinIO, Langfuse web/worker, and Grafana. The optional
AI gateway is omitted. Telemetry and Grafana preinstallation are disabled.
Containers use a uniquely named **internal** network, with no service egress or
published container ports. Dependencies are not host-published. Two host TCP
relays bind only `127.0.0.1:18300` (Langfuse) and `127.0.0.1:18301` (Grafana).
They carry bytes without inspecting or logging payloads. This avoids Podman's
internal-network NAT limitation without changing firewall/sysctl policy.
Do not expose these ports through a public tunnel.

Private configuration lives outside the checkout in an owner-only directory
(mode 0700); generated credentials and environment files are mode 0600. Never
print them, source them with shell tracing, inspect raw container environments,
or upload the directory. The dedicated plugin/config bind mounts use SELinux
relabeling; no global security policy is disabled. The Redis container runs as
container root to read its root-only mounted configuration, without additional
capabilities or privileged mode.

## Run once against a fresh stack

The verifier requires an initially empty project. Use a fresh storage directory
and stack for each full run; do not rerun it against an already seeded project.
First reconcile existing containers, ports, networks and available resources.
The commands below never ask for user or cloud credentials:

```sh
export LANGFUSE_CHECKPOINT_STORAGE="$(mktemp -d /tmp/langfuse-checkpoint.XXXXXX)"
node scripts/local-real-stack.mjs pull
node scripts/local-real-stack.mjs prepare
npm ci
npm run build
npm run package
npx playwright install chromium
node scripts/local-real-stack.mjs start
node scripts/local-real-stack.mjs applications
node scripts/local-real-stack.mjs relay-start
node scripts/local-real-stack.mjs wait
node scripts/verify-local-real-checkpoint.mjs
node scripts/local-real-stack.mjs status
```

`applications` waits for dependencies, extracts the packaged ZIP into private
storage, then mounts that installation read-only in Grafana. It never overwrites
an existing installation. `wait` bounds application readiness polling. On failure,
do not dump raw logs or browser state; use a process-side secret comparison and
report only sanitized status/shape information. No plugin runtime mutation or
setup dependency is introduced.

## What is verified

- Langfuse initialization creates only a disposable synthetic organization,
  project, user, and generated API key pair. Unauthenticated projects access
  returns 401; authenticated access returns 200.
- A process-side Grafana login supplies an HttpOnly session to an isolated,
  headless browser; no login form is recorded. The browser fills the plugin's
  secure-settings form and invokes the native **Save & test** button.
- Browser requests show precisely projects discovery followed by an
  Observations v2 GET with `fields=core`, `limit=1`, and a one-hour time window.
  The first response is a valid empty data array.
- Saved settings contain `secureJsonFields.basicAuthPassword: true`, not the
  secret. After reload, settings, boot data, rendered DOM and input values are
  inspected process-side for raw/encoded secrets. Browser request/response
  headers and textual bodies, console messages and page errors are also checked.
  Only the single legitimate secure-settings PUT may contain the secret.
- Setup-only native OTLP JSON ingestion, **outside plugin code**, seeds one
  synthetic span. V4's default `events_only` mode rejects legacy trace ingestion;
  the harness does not enable a migration bridge or use that legacy endpoint.
  Bounded polling waits for the new observation, then another native Save & test
  succeeds with one row and without resubmitting the secret.
- No browser Authorization header or direct Langfuse request is allowed. The
  authenticated real server accepting Grafana-proxied reads proves server-side
  authentication; there is no recording proxy or mock upstream in this path.
- The existing bounded direct-read smoke covers projects, Observations v2 and
  Metrics v2. All seven owned service logs are scanned process-side for generated
  secrets, without publishing their contents.
- The module delivered to Chromium must match both `dist/module.js` and the
  packaged ZIP. Sanitized evidence records HEAD, module/archive SHA-256, image
  digests, versions, HTTP statuses, row counts and audit counters.

The verifier disables HAR, trace, screenshot and video recording by not enabling
those capture features. Request data remains only in process memory. It writes
only `sanitized-evidence.json` (mode 0600). Review that file before publishing any
subset. Ordinary Grafana session cookies are expected; they are never printed or
included in evidence. This audit is a checkpoint, not a proof against every
encoding, browser extension, downstream deployment configuration or future server
version. Real upstream cancellation is not claimed here; deterministic proxy
cancellation coverage remains in the mock-backed E2E matrix.

## Stop, assess, and remove

```sh
node scripts/local-real-stack.mjs stop
# After assessing whether any synthetic-only volumes are still useful:
LANGFUSE_CHECKPOINT_DESTROY=1 node scripts/local-real-stack.mjs destroy
```

Stop terminates only the owned relay and labeled containers. Destroy refuses
running or ownership-mismatched resources, then removes only this stack's
containers, labeled volumes and network. It never prunes images or unrelated
resources. Keep only reviewed sanitized evidence if useful; then manually remove
this uniquely chosen private storage directory, which contains generated keys,
Grafana's persisted credentials and local setup files. Images may remain cached
for subsequent authorized runs. No cleanup step authorizes deleting unrelated
volumes, services or images.
