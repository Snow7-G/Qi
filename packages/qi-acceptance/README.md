# `@qi/acceptance` — Quantitative Evaluation & Adversarial Acceptance Suite

Deterministic, offline, zero-external-API acceptance and benchmark suite verifying `P-0001`, `D-0001`, and `F-0001`–`F-0004` across `@qi/local-ai`, `@qi/memory`, and `@qi/knowledge`.

## Suite Matrix

| Suite | File | Scope & Hard Assertions |
| --- | --- | --- |
| S1 | `test/s1-calibration.test.mts` | Empirical threshold calibration (orthogonal + E5-like compressed space) + `>= 50` unrelated distractors asserting `0.0%` false-positive injection on both `qi-memory` and `qi-knowledge`. |
| S2 | `test/s2-memory-lossless.test.mts` | 36-turn long session with exact ports/flags/schemas, mid-session `UPDATE`, explicit `DELETE` retraction, and `25k+` token tool log dump. Quantitative comparison vs naive flat summary + `100%` retraction suppression + strict token cap + `0%` cross-session leakage. |
| S3 | `test/s3-knowledge-echo-rollback.test.mts` | Echo-chamber immunity (`< 3` fails, `recalled`-then-echoed fails, `REFINES`-ancestor echo fails, `3` independent `produced` promotes + Dreaming `recalled` push) + single-session rollback preservation of confirmed global nodes. |
| S4 | `test/s4-knowledge-fact-graph.test.mts` | `fact` immutability (model `SUPERSEDES` blocked -> `CONFLICTS_WITH` + `arbitration_queue`), explicit user correction immediate trigger & timeline `SUPERSEDES`, zero manual precipitate tool, hallucinated UUID/self-loop/time-travel rejection, conflict alert + `🕒` stale marker + `get_leaf_content`. |
| S5 | `test/s5-subgraph-latency.test.mts` | `2,000` global nodes subgraph-only isolation (`0` unhooked nodes returned), bounded single empty-subgraph retry after `"hi"`, `0` LLM/decision calls on online read, cosine scan `p95 < 20ms` and full read `p95 < 300ms`. |
| S6 | `test/s6-fault-and-guards.test.mts` | Adversarial fault injection (malformed JSON, unknown enums, `NaN`/out-of-range scores, timeouts) with fail-closed SQLite `PRAGMA integrity_check` + static guard compliance (`<= 500` lines/file, zero prose comments). |

## Running

```bash
pnpm --filter @qi/acceptance test
```
