<div align="center">

<img src="./apps/desktop/resources/icon.png" alt="qi" width="84" />

# qi

**Local-first coding agent shell with lossless session memory and soft-asset Recursive Self-Improvement.**

[![License: MIT](https://img.shields.io/badge/license-MIT-111827.svg)](./LICENSE)
[![Pi Core](https://img.shields.io/badge/pi--core-0%20edits-10b981.svg)](#architecture)
[![Storage](https://img.shields.io/badge/storage-node%3Asqlite%20WAL-2563eb.svg)](#packages)
[![Local AI](https://img.shields.io/badge/local--ai-ONNX%20E5%20%2B%20Ollama-6a55f2.svg)](#benchmarks)

<br />

<a href="./docs/media/qi-rsi-intro.mp4">
  <img src="./docs/media/qi-rsi-intro-poster.png" alt="Watch qi Soft-Asset RSI walkthrough (1:28, English)" width="760" />
</a>

<sub>▶ <a href="./docs/media/qi-rsi-intro.mp4">Watch the 88-second English Soft-Asset RSI walkthrough (1080p MP4)</a></sub>

</div>

---

Most coding agents conflate **short-term conversation recall** with **long-term learning**, causing context drift, noisy injections, and self-reinforcing hallucinations.

**qi** cleanly decouples them into two independent, zero-server TypeScript services mounted onto [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi) purely through standard Extension hooks — without modifying a single line of Pi core:

- **`@qi/memory` — Remember everything in this session.** Strict single-session isolation, Mem0-style incremental ledger (`ADD / UPDATE / DELETE / NOOP`), and Small-to-Big 1:N parent hooks back to immutable verbatim excerpts.
- **`@qi/knowledge` — Get better across sessions.** Soft-asset Recursive Self-Improvement (RSI) knowledge graph with logical B+ tree storage, multi-hook subgraph slicing, two-stage quality gates, anti-echo-chamber promotion, `fact` immutability, and a 100% subgraph-only zero-LLM online read path.

---

## Architecture

```mermaid
flowchart LR
  Pi["Pi Coding Agent Runtime<br/>(unmodified core)"]

  subgraph Host["qi Desktop Host (apps/desktop/electron/qi)"]
    ExtM["qi-memory Extension<br/>before_agent_start · session_before_compact"]
    ExtK["qi-knowledge Extension<br/>before_agent_start · agent_settled · get_leaf_content"]
  end

  subgraph Services["Independent Local Services (Zero External Servers)"]
    Mem["@qi/memory<br/>Single-Session Lossless Ledger<br/>memory.db"]
    Know["@qi/knowledge<br/>Cross-Session RSI Graph<br/>knowledge.db"]
    Local["@qi/local-ai<br/>node:sqlite WAL · ONNX E5 · Empirical Calibration · Decision Engine"]
  end

  Pi <--> ExtM
  Pi <--> ExtK
  ExtM --> Mem
  ExtK --> Know
  Mem --> Local
  Know --> Local
```

### Design Invariants

| Plane | Core Principle | Enforced Mechanics |
| --- | --- | --- |
| **Memory** (`@qi/memory`) | **Lossless within one session** | Zero cross-session queries; Small-to-Big parent hooks preserve exact ports, flags, and stack traces across `UPDATE`; live-window deduplication; strict token budget cap with head+tail truncation for oversized tool logs. |
| **Knowledge** (`@qi/knowledge`) | **Quality over quantity (Soft-Asset RSI)** | Strictly 2 node classes (`raw_fact`, `knowledge`: `fact \| experience`), 5 edge types, zero `Entity`/`Session` nodes; immutable `content_blobs` leaves; zero manual precipitate button — background **Dreaming** + explicit strong-dissatisfaction-only immediate precipitation. |
| **Anti-Hallucination & Safety** | **Deterministic code guards over LLM trust** | **Anti-echo-chamber**: observation-pool `experience` promotes globally only after `>= 3` distinct independent `produced` sessions (excluding sessions that had `recalled` the node or its `REFINES` ancestors). **`fact` immutability**: model-proposed `SUPERSEDES` on `fact` is blocked and routed to `CONFLICTS_WITH` + `arbitration_queue`. |
| **Online Read Path** | **Fast, silent on misses, zero LLM calls** | 100% current-session subgraph only (`node_hooks`); bounded single retry if turn 1 is generic (`"hi"`); empirically calibrated E5 threshold (`0%` false injection); mandatory `CONFLICTS_WITH` alerts + `🕒` stale marker + session-scoped `get_leaf_content(uuid)`. |

---

## Benchmarks

### 1. Real Hardware — Apple M5 (24 GB) · Local ONNX `multilingual-e5-small` (q8) + Ollama `qwen2.5:1.5b`

| Metric | Measured Result | Notes |
| --- | --- | --- |
| **Empirical E5 Calibration** | `negMax = 0.8576` → **`threshold = 0.891`** | Separates E5 anisotropic negatives (`0.828–0.858`) from positives (`0.884–0.896`) in **177.9 ms** |
| **False-Positive Injection (50 bilingual distractors)** | Memory **`0.0%`** · Knowledge **`0.0%`** | Zero spurious context injected on unrelated CN/EN queries |
| **Cross-Lingual Positive Recall** | Memory **Hit** · Knowledge **Hit** | English query accurately retrieves Chinese knowledge node |
| **End-to-End Online Latency (incl. ONNX inference)** | Memory **`p50 2.22 ms / p95 3.12 ms`**<br>Knowledge **`p50 2.26 ms / p95 3.03 ms`** | **~95x faster** than `< 300 ms` budget |
| **Local Ollama RSI Gates (`qwen2.5:1.5b`)** | Noise **`DROP` (565 ms)** · Tech **`PASS_OBSERVE` (1.83 s)** · Correction **`IMMEDIATE` (724 ms)** | End-to-end node extraction with CJK-aware information-length validation |

### 2. Deterministic Acceptance & Adversarial Red-Team Suite (`@qi/acceptance`, S1–S7)

| Suite | Focus | Key Assertion |
| --- | --- | --- |
| **S1** | Calibration & Distractors | `0.0%` false injection over 52 bilingual distractors across orthogonal & E5-compressed spaces |
| **S2** | 36-Turn Lossless Memory | **`100%`** exact-detail recall vs **`0%`** naive flat summary; `100%` retraction suppression; `0%` cross-session leak |
| **S3** | Anti-Echo-Chamber & Rollback | Blocks `recalled` & `REFINES`-ancestor echoes; promotes at `3` independent sessions; rollback preserves global nodes |
| **S4** | Fact Immutability & Graph Guards | Blocks model `SUPERSEDES` on `fact`; rejects hallucinated UUIDs, self-loops, and time-travel edges |
| **S5** | 2,000-Node Subgraph Isolation | `0` unhooked leaks; `0` online LLM/decision calls; cosine `p95 = 0.018 ms`, full read `p95 = 0.36 ms` |
| **S6** | Fault Injection & Code Hygiene | Fail-closed SQLite `PRAGMA integrity_check = ok`; `0` files > 500 lines across 38 source files |
| **S7** | Cross-Vendor Codex Red-Team Regressions | Failed-COMMIT recovery, collapsed-embedder fail-closed, concurrent mount serialization, rollback restoration |

---

## Packages

```text
packages/
├── qi-local-ai      # node:sqlite WAL, ONNX/HTTP embeddings, empirical calibration, DecisionEngine
├── qi-memory        # Single-session lossless Small-to-Big memory service & Pi Extension
├── qi-knowledge     # Cross-session RSI knowledge graph, Dreaming, gates, subgraph read & Pi Extension
└── qi-acceptance    # Deterministic benchmark suite (S1–S7) & live local ONNX + Ollama smoke runner
apps/desktop/
└── electron/qi/     # Thin Electron host wiring into builtinExtensions (zero Pi-core edits)
```

---

## Quickstart

Requires **Node 22.19+** and **pnpm 10+**.

```bash
# Install and build all qi services
pnpm install
pnpm --filter @qi/local-ai --filter @qi/memory --filter @qi/knowledge --filter @qi/acceptance run build

# Run unit tests + deterministic quantitative acceptance suite (S1–S7)
pnpm --filter @qi/local-ai test
pnpm --filter @qi/memory test
pnpm --filter @qi/knowledge test
pnpm --filter @qi/acceptance test

# Run desktop typecheck, workspace/architecture guards, and unit tests
pnpm --filter @pi-gui/desktop run typecheck
pnpm check:workspaces && pnpm check:architecture
pnpm test:desktop-unit
```

### Live Local ONNX + Ollama Smoke Benchmark

```bash
QI_LIVE_SMOKE=1 \
QI_OLLAMA_URL="http://127.0.0.1:11434" \
QI_OLLAMA_MODEL="qwen2.5:1.5b" \
pnpm --filter @qi/acceptance run smoke:live
```

Optional environment overrides for `qi` desktop (`apps/desktop/electron/qi/qi-services.ts`):

| Variable | Purpose |
| --- | --- |
| `QI_EMBEDDING_BACKEND` | `onnx` \| `deterministic` (auto-detects `~/.cache/qi-models` when present) |
| `QI_EMBEDDING_URL` / `QI_EMBEDDING_MODE` | OpenAI or Ollama compatible HTTP embedding endpoint |
| `QI_OLLAMA_URL` / `QI_OLLAMA_DECISION_MODEL` | Local Ollama endpoint & model (auto-detects `~/.ollama/models`, default `qwen2.5:1.5b`) |
| `QI_LLM_URL` / `QI_LLM_API_KEY` / `QI_LLM_MODEL` | Optional OpenAI-compatible extractor & reviewer endpoint |
| `QI_JEV_API_KEY` | Optional TypeSafe AI Jev decision backend |

---

## Credits & License

Built on top of the MIT-licensed [`pi-gui`](https://github.com/minghinmatthewlam/pi-gui) desktop shell and [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi). Released under the [MIT License](./LICENSE).
