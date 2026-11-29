# ADR-0003: Bound observation pagination independently of rows

- Status: Accepted (explicit maintainer approval in the implementation session)
- Date: 2026-11-29
- Tracker: [#65](https://github.com/lihor-hub/langfuse-grafana-datasource/issues/65), [#9](https://github.com/lihor-hub/langfuse-grafana-datasource/issues/9)

## Context

The [pinned Langfuse v4.88.0 Observations v2 contract](https://github.com/langfuse/langfuse/blob/9eea2e60a1222936d78a28a0f0b2cafe690fc2a5/fern/apis/server/definition/observations.yml)
permits empty pages with continuation cursors. The observation runner previously
rejected these to prevent endlessly advancing cursors from bypassing its row
ceiling. Removing that guard alone would allow unbounded requests.

The maintainer explicitly approved this policy before implementation; approval
is recorded on #65. It supplements the original observation-query specification
and leaves ADR-0001's frontend-only, read-only Grafana proxy design unchanged.

## Decision

Each observation query target execution may dispatch **at most 50 sequential
observation-list requests**, counting the first request and every empty or
nonempty page. This fixed budget is independent of the existing 1–5,000 row
ceiling (default 1,000). Page size remains the smaller of 1,000 and remaining
rows. Valid empty continuation pages are followed using their exact opaque
cursor; only the absence of a continuation cursor establishes exhaustion.

After validating the last permitted response:

1. Cancellation, HTTP failures, malformed/oversized pages and repeated cursors
   remain errors, including on request 50. They never become successful partial
   target results. Successful peer targets retain their existing behavior.
2. A final page without a cursor completes normally, without a budget warning.
3. Reaching the row ceiling retains the existing row-truncation behavior.
4. Otherwise, a remaining cursor ends pagination with collected rows and a
   fixed warning: "Observation results may be incomplete: stopped after 50
   page requests. Narrow the time range or filters."

The warning applies even to an empty typed table/log frame: that result is not
proof that no matches exist. Request 51 is never dispatched. The budget resets
for a new target execution; it is not a dashboard-wide quota or a time bound.

Cancellation uses the same AbortSignal before and after each request. No
cursor, upstream response text, credential, URL or cancellation reason enters
a notice. There are no retries, completion probes, new persisted settings or
editor controls. Scores, Metrics, discovery and connection probes are unchanged.

## Alternatives and consequences

A ceiling-derived budget such as `10 * ceil(ceiling / 1000)` would allow 10–50
requests, but desired row count does not predict empty-page traversal depth.
A fixed 50 is easier to explain and audit, with headroom over ordinary full-page
reads (1–5 requests). It is a deliberate safety default, not a measured optimum
or a Langfuse plan quota. Sparse results can now stop before the row ceiling,
even if every response contains rows; the visible warning makes that explicit.

An error at budget exhaustion would discard otherwise valid collected rows.
The approved partial-with-warning policy instead matches existing row-ceiling
semantics. Actual transport or response-integrity errors still fail the target.

Validation must cover empty/nonempty sequences, exact opaque cursors, empty and
populated exhaustion, final-page/row-ceiling boundaries, final-page errors,
cancellation, redaction and successful peer results. Synthetic fixture and real
Grafana-proxy browser regressions supplement unit tests; no real credentials
or live Langfuse host are required or implied.
