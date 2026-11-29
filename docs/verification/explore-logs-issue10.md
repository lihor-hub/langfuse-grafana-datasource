# Explore observation logs acceptance: issue #10

## Scope and dependency

Follow-up to the [original observation/score audit](observation-score-issues.md)
and PR #69, based independently on main commit
`10add172b2daa108e6a4d8a307c11cdbbced2b5f`. Logs, fallback bodies, canonical
format switching and configured UI links already exist. This change adds the
missing browser evidence and a reserved synthetic UI root in development
provisioning; it introduces no plugin runtime or user-facing feature changes.
No feature changelog entry is therefore needed.

Issue #10 explicitly depends on #9. [PR #70](https://github.com/lihor-hub/langfuse-grafana-datasource/pull/70)
was open at this audit's start and is now **merged**, with issue #9 closed.
The #10 branch includes current main
`fe5ba9b2cb2c5559e561a93d7000baf7c3790d30` through a non-rewriting reconciliation
merge. The sole conflict was this audit family's follow-up introductions;
resolution retains both the #10 browser evidence and PR #70's approved #65/#9
pagination evidence. No tests or runtime behavior were dropped or newly changed.
The new label/link scenarios remain restricted to one SPAN; the full CI matrix
also retains PR #70's request-budget scenarios. Final tested HEAD and check URLs
belong in the PR body. This branch reconciliation does not merge the PR into main.

## Criterion-level evidence

| #10 acceptance criterion                                                 | Durable evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Explore defaults to logs; dashboards to tables                           | Context-default tests in `src/editors/ObservationQueryEditor.test.tsx`, runner tests in `src/queries/observations.test.ts`, populated-context dispatch in `src/mixedQueries.integration.test.ts`, and existing Explore/dashboard cases in `tests/e2e/observations.spec.ts`. The new browser tests omit `format` and verify the Logs control is selected.                                                                                                                      |
| Timestamp/body/severity/ID/labels/frame metadata follow Grafana contract | `src/transformers/observations.test.ts` asserts exact field names/types, time values, normalized severity and `log-lines`/preferred logs metadata. New browser scenarios render those frames in native Explore logs and open native log details.                                                                                                                                                                                                                              |
| Name/status/input/output with name fallback                              | Transformer coverage includes missing status, unselected input, structured selected input, selected output and unnamed fallback. Existing merged browser regressions cover null status and unrequested output falling back to `demo-span` without enabling io; existing output-body browser case renders Synthetic output.                                                                                                                                                    |
| Selected low-cardinality context, not trace/user/session labels          | New `tests/e2e/observation-logs-links.spec.ts` runs basic-only and detailed-group queries. It verifies rendered `type/environment` labels, all six selected context labels when requested, absence of unselected model/trace-context/prompt labels, and absence of `id/projectId/traceId/userId/sessionId` label keys. Detailed responses assert trace/user/session IDs actually arrived, avoiding an empty-fixture false positive. Transformer tests pin the full allowlist. |
| Usable trace/observation links to configured UI, never proxy             | New browser tests open log details, assert native data-link titles, exact hrefs including configured deployment subpath and row-specific IDs, `_blank` targets and no proxy path, then click both links and verify the opened synthetic destination URL and document. Transformer tests additionally cover encoded IDs, rejected proxy/invalid UI roots and missing context.                                                                                                  |
| Table/log switching preserves canonical query                            | Existing component/browser coverage plus the new rich-context browser round trip checks the complete canonical definition after table → logs, not just a selected format control.                                                                                                                                                                                                                                                                                             |
| Component, transformer and Explore E2E fallbacks/labels/links            | The suites above supply component/transformer coverage; merged fallback browser cases and new actual label/link browser scenarios complete the previously missing evidence. Final-head six-host CI is required; test discovery alone is not execution.                                                                                                                                                                                                                        |

## Verified Grafana seams, not guessed selectors

Source inspected for Grafana 12.3.11 and 13.3.2:

- [Legacy LogsMetaRow](https://github.com/grafana/grafana/blob/v12.3.11/public/app/features/explore/Logs/LogsMetaRow.tsx)
  uses LogLabels for common labels, showing three before the accessible
  `Expand labels` button.
- [Legacy LogLabels](https://github.com/grafana/grafana/blob/v12.3.11/public/app/features/logs/components/LogLabels.tsx)
  and [current LogLabels](https://github.com/grafana/grafana/blob/v13.3.2/public/app/features/logs/components/LogLabels.tsx)
  render literal `key=value` text. Assertions distinguish these label strings
  from separate identifier fields and data links, which are allowed.
- [Legacy LogRow](https://github.com/grafana/grafana/blob/v12.3.11/public/app/features/logs/components/LogRow.tsx)
  and [current LogLine](https://github.com/grafana/grafana/blob/v13.3.2/public/app/features/logs/components/panel/LogLine.tsx)
  open details on body click.
- [Legacy LogDetailsRow](https://github.com/grafana/grafana/blob/v12.3.11/public/app/features/logs/components/LogDetailsRow.tsx)
  and [current LogLineDetailsLinks](https://github.com/grafana/grafana/blob/v13.3.2/public/app/features/logs/components/panel/LogLineDetailsLinks.tsx)
  use DataLinkButton, exposing the link title and resolved href to native
  browser anchors. The test checks actual navigation, not merely raw URL fields.

## Verification boundary

The provisioned UI root is `https://ui.example.test/langfuse`, never a real
Langfuse host. Browser context routing fulfills only this reserved synthetic
UI destination when a data link opens it. It does not stub the observation API,
Grafana data proxy, authentication, transformed log frames or Grafana's data-link
resolution. This proves Grafana navigation to the configured URL, not existence
of a real Langfuse deployment or live upstream UI availability.

No real credentials/hosts, captured customer content, external service installs,
new generic HTTP/mutation operations, support-floor changes or release actions.
Full existing cancellation/redaction/partial-error regressions remain applicable.
Docker is unavailable locally; final-head browser execution is performed by CI.
Exact tested commit, check counts and CI URLs are recorded in the PR body after
completion, rather than manufacturing local browser evidence.
