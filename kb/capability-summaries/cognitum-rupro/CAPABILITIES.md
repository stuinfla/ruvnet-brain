Updated: 2026-12-07 14:57:00 EST | Version 1.0.0
Created: 2026-12-07 14:57:00 EST

# RuPro (RuFlo UI by Cognitum) — Public User & Operations Guide

RuPro (also called ruPro, RuotPro, or RuFlo UI) is the paid commercial desktop, web, and mobile workspace from Cognitum One for driving the RuvNet ecosystem (RuFlo, RuVector, MetaHarness, and ruOS).

This public Brain entry covers **how to install, verify, configure, and drive RuPro effectively**. Proprietary source code, internal architecture, algorithms, and private service internals are strictly excluded from public bundles.

## 1. Quick Setup & Presets

- **Verify your machine first:** Run `npx ruvnet-brain --doctor --rupro` (or `--json`) for a read-only check of host compatibility, `RuPro.app`, persistent runtime, `~/.rupro/setup/prereqs.lock`, and coding agent CLIs.
- **macOS requirement:** Native `RuPro.app` requires **Apple Silicon (arm64)**.
- **Installer presets (`rupro-setup`):**
  - `use`: `RuPro.app` + `claude` (recommended: `gh`) — best starting point for students.
  - `agents`: `RuPro.app` + `claude` + `codex` + `gemini` (recommended: `gh`).
  - `develop`: Full source toolchain (`git`, Node `24.21.0`, `rust`, Xcode, `npm run desktop:doctor`).
- **User-scope npm prefix:** RuPro Setup uses `~/.rupro/npm` (never `sudo npm`).

## 2. Sign In, Connection & Getting Started

1. Open **RuPro** and choose **Sign in or create account** (completes Cognitum sign-in in your default browser; if nothing pops up, check for an already-opened browser tab).
2. Confirm the local RuFlo server connection (**Set up my connection → Connect & open workspace**).
3. Inside **Getting started → Quick setups**:
   - Choose **New project** or **Existing project**, review the preset grid, and always click **Show dry run** before **Apply**.
   - Quick Setups writes a pinned `ruflo-pinned` entry into `.mcp.json` and runs `ruflo init` with project-local flags so your global configs stay clean.
   - Every applied setup writes a local receipt under **Settings → Setups** with reversible **Undo…** support.

## 3. Projects vs. Workspaces (Parallel Agent Isolation)

- **Add a project:** Registers an existing local Git clone directly (shared files and current branch).
- **New Workspace:** Creates an isolated Git worktree on a new branch inside the managed workspaces folder so parallel agents never overwrite each other's work.
- Persistent PTY terminals belong to the local runtime and **survive closing the RuPro window**. Never kill the background terminal daemon casually to refresh the UI.

## 4. Core Capabilities You Can Drive

- **Workspace & Agent Terminals:** Run Claude Code, Codex, Gemini CLI, and RuFlo TUI side-by-side with files, diffs, worktrees, and workspace boards.
- **RuFlo Explorer & Mission Control:** Plan missions, manage agent teams, inspect recorded tasks, and run templates and guided workflows.
- **RuVector Explorer:** Browse collections, run semantic/HNSW search, inspect graphs, and manage RVF snapshots.
- **Library & Service Plugins:** Review pinned CLI manifests (`RuFlo`, `RuVector`, `MetaHarness`) and launch commands in dedicated terminals after reviewing arguments.
- **ruOS Desktops:** View and control authorized ruOS desktops, snapshots, and streams when connected to an owning host.
- **Walkthrough & Demo Studio:** Six-chapter built-in guided tour with offline video/audio overviews, transcripts, and slides.

## 5. Traveling & Remote iPhone / iPad Access (Tailscale)

1. Connect both your desktop host and iPhone/iPad to the **same Tailscale tailnet** and allow TCP port `8789` (or your chosen RuPro port) in your tailnet policy. Keep router port forwarding **OFF**.
2. On the desktop app: open **Project settings → Phone access → Network → Private network**, select your exact **Tailscale IPv4 address**, and choose **Enable phone access**.
3. Click **Pair phone**, then open RuPro on your iPhone/iPad, tap **Pair Desktop**, and scan the QR code (or paste the private `ruv://pair` link). Keep pairing links private and revoke lost devices from the desktop. *(Until RuPro Mobile ships on public TestFlight, install the free **Orca** iOS app from the App Store and swap the pairing URL prefix from `ruv://` or `ruflo://` to `orca://` before pairing.)*
4. **Verify before you travel:** Turn **Wi-Fi OFF** on your phone (cellular + Tailscale ON), open a workspace, and confirm live terminal output. If it fails, check **Network diagnostics** on the phone, verify the desktop is awake, and confirm the listener and tailnet policy.
