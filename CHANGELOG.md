# Changelog

<!-- markdownlint-configure-file { "MD024": { "siblings_only": true } } -->

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## Unreleased

## 0.2.3 (2026-12-29)

### Security

- Update development dependencies with published critical and high severity
  advisories: cross-spawn, domutils, parse5, websocket-driver, DOMPurify and
  PapaParse. None of them are bundled in the plugin archive, and plugin
  behavior is unchanged from 0.2.2.

## 0.2.2 (2026-12-29)

### Changed

- Require Grafana 13.1.0 or newer. On Grafana 12.3 to 13.0, a Grafana bug
  crashes Explore when a query editor dropdown such as Query kind changes.
  Upgrade Grafana before installing this version; 0.2.1 and earlier declared a
  12.3.0 minimum. Langfuse requirements are unchanged.

### Added

- Add an optional, separately operated Node read-only gateway with independent
  ingress/upstream credentials, fixed four-GET allowlist, redirect isolation,
  bounded resources and adversarial synthetic tests. The frontend-only plugin
  and normal Compose deployment are unchanged. Operators must migrate secrets
  and enforce network routing; this does not provide field-level privacy.
- Add locally runnable Grafana/Langfuse stable-release and API-contract watches,
  offline planner/provisioning regressions, and a bounded Pi maintenance skill.
  A weekly BB schedule reuses existing authentication and proposes tested
  compatibility PRs without automatic merging, signing or releases. Activation
  requires the setup to be merged to main; setup can be provisioned paused first.

### Fixed

- Use an absolute README link to the gateway guide so it works in the catalog.
- Keep the development Grafana listener on loopback and require sign-in by
  default. Explicit anonymous development access is Viewer-only. Run Grafana
  and its development supervisor as a non-root user with read-only plugin and
  provisioning inputs, without mounting the checkout into Grafana. Document
  private administrator bootstrap and preserve native login/provisioning tests.
- Follow valid empty Observations v2 continuation pages without changing opaque
  cursors. Bound each observation target to 50 page requests independently of
  its row ceiling; return collected rows (including an empty typed schema) with
  a visible incomplete-results warning when that budget runs out with a cursor.
  Final pages, row-ceiling truncation and cancellation/response/HTTP errors keep
  their existing semantics. Scores, Metrics and connection probes are unchanged.

## 0.2.1 (2026-11-27)

### Changed

- Replace the generic dashboard icon with the unmodified official Langfuse color
  mark for both plugin icon sizes, with source attribution and trademark notices.
- Upgrade the development signing tool to `@grafana/sign-plugin` v4 and move
  development/CI to Node.js 24.15.0 or newer within 24.x for its native proxy
  support. Grafana and Langfuse runtime compatibility are unchanged.
- Build against Grafana 13.3 frontend packages and React 19. The plugin keeps
  using the host Grafana's React at runtime; the declared Grafana 12.3 minimum
  is unchanged and remains subject to the browser test matrix. See
  [ADR-0002](docs/adr/0002-build-against-react-19.md).
- Make the catalog README user-facing by removing development instructions,
  pre-release notices, project/release status and maintainer-only sections.

### Fixed

- Ignore empty Query kind and observation Log body Combobox selections instead
  of crashing the editor; preserve the current selection and query drafts.
- Synchronize FTP test-fixture control/data callbacks without relying on socket
  event ordering; retain both successful-transfer and host-pinning assertions.

## 0.2.0 (2026-11-15)

### Added

- Platform AI observability dashboard with eleven aggregate data panels,
  operator guidance, datasource selection and synthetic development provisioning.
- Metrics v2 guided/JSON editors, view-specific capabilities, typed filters,
  grouping, ordering, units and bounded time-series/table frames.
- Histogram heatmap cells with a lossless table fallback when bounds or time
  intervals cannot be represented reliably.
- Bounded Observations v2 tables and Explore logs, all ten observation types,
  selective payload groups and verified project-scoped Langfuse links.
- Scores v3 tables for all five native value types, documented CSV filters,
  optional field groups and bounded sequential pagination.
- Dashboard variable editor, bounded dimension discovery, instance-local cache,
  shared-request cancellation and safe scoped-value interpolation.
- Mixed-query dispatch with a shared four-target concurrency limit, stable
  empty schemas, safe partial-failure notices and cancellation.
- Runtime response guards, classified safe errors, no plugin-owned retries and
  conditional Retry-After display with an explicit unavailable-timing fallback.
- Synthetic API fixtures and feature browser scenarios, opt-in real-host smoke
  checks, onboarding guides, deterministic unsigned ZIP/checksums and local
  release/secret validation.
- Dashboard interpretation/import guide, query/frame/component tests and a
  provisioned-dashboard browser test.

### Changed

- Updated Grafana lint tooling using its public configuration entrypoint and
  retained ESLint 9 for React plugin compatibility.
- Raised the development Node.js minimum to 22.22.2 for updated lint tooling.
- Ordinary CI and release-candidate automation remain unsigned and cannot
  publish a GitHub release or submit to the catalog merely because a signing
  token exists.

### Fixed

- Preserve malformed advanced query members as editable JSON instead of
  rendering unsafe guided controls and crashing the metrics or score editor.
- Limit Playwright discovery to browser specs so Node fixture and real-host
  smoke suites run only through their explicit commands.
- Reject metric responses exceeding the requested row limit instead of
  trusting the upstream server to enforce the plugin's result bounds.

### Security

- Update compatible toolchain dependencies and harden FTP control-host pinning
  with a narrowly scoped dependency override and loopback compatibility tests.
  Remaining moderate/low dependency findings are documented and not waived.

## 0.1.1 (2026-08-06)

### Added

- Open-source project policies, community health files, repository governance,
  and maintainer release documentation.

### Changed

- Prepared the repository for the first public pre-release verification.
