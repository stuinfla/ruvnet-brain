Updated: 2026-11-29 03:05:00 EST | Version 5.4.1 — Agentics Foundation Video Transcript Pipeline (`agentics-videos`)

# Agentics Foundation Video Transcript Pipeline (`agentics-videos`)

Updated: 2026-11-28 | Store: `agentics-videos` (`~/.cache/ruvnet-brain/kb/agentics-videos.big.rvf`)

## Purpose

Continuously ingests all Agentics Foundation / Reuven Cohen (rUv) weekly talks, Thursday/Friday Hackerspace sessions, and live demos from [`https://video.agentics.org/`](https://video.agentics.org/) (rolling 185-day / ~6-month window, skipping `<180s` empty live-stream stubs) into RuvNet Brain with **≥ 98% verified recall** — and **re-verifies that recall gate automatically every single evening** whenever new or updated videos are ingested.

## The Exact Encoding & Retrieval Standard (Why Every Piece Matters)

Long 2-hour Zoom transcripts fail standard single-file code-repo embedding if ingested naively. This pipeline enforces five non-negotiable invariants on every run:

1. **Speaker-Labeled WebVTT + RuvNet ASR Normalization:**
   - Captures a fresh portal `x-kms-nonce` and Kaltura `ks` via headless Chrome (`Playwright`), then downloads `Zoom_TRANSCRIPT` WebVTT captions directly from Kaltura API v3 (`caption_captionasset/action/list` + `serve`).
   - Normalizes common Zoom ASR mishearings (`roof flow` → `RuFlow`, `roof vector` → `RuVector`, `roof bot` → `RuBot`, `roof OS` → `RuOS`, `agentix` → `Agentics`, `meta harness` → `MetaHarness`) while preserving exact `[HH:MM:SS]` timestamps and speaker names.
2. **Uniquely-Pathed 10-Minute Spoken Chapter Splitting (Prevents Doc-Collapse):**
   - Each video is written into its own folder `<date>-<entry_id>-<slug>/`:
     - `00-overview.md` — Title, date, duration, entry ID, canonical portal URL, tags, speakers, description, and a timestamped chapter timeline TOC.
     - `01-000m00s.md`, `02-010m00s.md`, `03-020m00s.md`, … — 10-minute (`600s`) spoken chapters, each with its own unique file path and provenance header.
   - **Why:** `kb/forge-ask.mjs` collapses hits by file `path`. Splitting each 2-hour session into 10-minute chapter files prevents doc-collapse from crushing a 2-hour talk into a single arbitrary window and allows BM25 + cross-encoder retrieval to pinpoint the exact 10-minute spoken segment.
3. **Full RuvNet Brain Transcript Pipeline (`HNSW + BM25 + Global Cross-Encoder`):**
   - `agentics-videos` is registered in `TRANSCRIPT_STORES` in `kb/forge-ask-all.mjs` (both in repo and active `~/.cache/ruvnet-brain/kb/forge-ask-all.mjs`).
   - This automatically widens the dense candidate pool (`Math.max(pool, 24)`) and adds `meetingBm25Candidates` (top-40 lexical rescue) before the single global cross-encoder reranks all candidates.
4. **Canonical Cross-Repo Routing & Nightly Update Persistence:**
   - `kb/card-lane.mjs` treats explicit Agentics/rUv video/talk/Hackerspace queries as a canonical scope (`agentics-videos`), so queries like *"What did rUv explain in the Agentics video about RVM?"* route to `agentics-videos` even when a code repository (`rvm`, `ruvector`, `ruflo`) is also named.
   - `repo-aliases.json` maps video/talk phrases (`agentics video`, `weekly talk`, `ruv video`, `friday hackerspace`, `video.agentics.org`, etc.) to `agentics-videos`.
   - `capability-cards.md` includes the `## agentics-videos` card.
   - `SOURCE.json` stamps `stores['agentics-videos']` with `kbName: 'agentics-videos'`, `origin: 'local-ingest'`, and `updateManaged: false` (paired with `RVF-GENERATIONS.json`) so the 3:30 AM public Brain updater (`kb/forge-update.mjs`) never overwrites or deletes the local video store.
5. **Mandatory Nightly `>= 98.0%` Recall Self-Test Gate:**
   - Every run that ingests new/updated videos (and any manual `--verify-only` check) runs `verifyRecall()` against the live `searchAll` engine across three test suites:
     - **Part A (100% Video Coverage):** Every single transcripted video in the store queried through `searchAll({ repos: ['agentics-videos'], k: 5 })`.
     - **Part B (Unassisted Cross-Repo Routing):** Multi-store `searchAll({ k: 5 })` across all 211+ stores with **zero** `--repos` hint (including queries that also name code repos like `RVM` and `RuVector`).
     - **Part C (Title-Free Conceptual / Spoken Recall):** Concept/idea queries with zero video-title words, verifying retrieval of the exact video and `[HH:MM:SS]` spoken transcript.
   - Writes a machine-readable receipt to `~/.cache/ruvnet-brain/agentics-videos-src/last-recall-report.json`.
   - **Hard Fail:** Exits non-zero (`exit 1`) if overall measured Recall@5 drops below **98.0%**.

## Operations & Nightly Schedule

- **Script:** `/Users/stuartkerr/code/ruvnet-brain/scripts/ingest-agentics-videos.mjs`
- **macOS LaunchAgent:** `~/Library/LaunchAgents/com.ruvnet.agentics-videos.plist` (runs daily at **02:45 AM** local time, 45 minutes before the 03:30 AM Brain updater).
- **Incremental speed:** When no new videos have been published, the nightly run checks the portal, confirms all entries are current, re-stamps metadata, and exits in ~15 seconds without re-embedding. When new videos arrive, only the new/changed chapter chunks are embedded incrementally via `kb/forge-refresh.mjs`, followed immediately by the full `>= 98%` recall gate.

## Commands

```bash
# Incremental nightly sync (skips unchanged videos; ingests + verifies >=98% if new videos exist)
node /Users/stuartkerr/code/ruvnet-brain/scripts/ingest-agentics-videos.mjs

# Re-run the mandatory >=98% recall gate right now without re-fetching
node /Users/stuartkerr/code/ruvnet-brain/scripts/ingest-agentics-videos.mjs --verify-only

# Full re-fetch, re-split, re-forge, and recall gate
node /Users/stuartkerr/code/ruvnet-brain/scripts/ingest-agentics-videos.mjs --full

# Inspect latest nightly recall receipt
cat ~/.cache/ruvnet-brain/agentics-videos-src/last-recall-report.json
```
