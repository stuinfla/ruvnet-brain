---
name: rupro-setup
description: Guided setup, verification, and troubleshooting for RuPro (also called ruPro, RuotPro, or RuFlo UI by Cognitum). Use whenever a user or student asks to set up RuPro, verify their RuPro install, troubleshoot RuFlo UI, connect agents (Claude Code, Codex, Gemini CLI, RuFlo) to RuPro, set up Quick Setups or isolated worktrees, or pair an iPhone/iPad over Tailscale. Runs the live read-only RuPro diagnostic first so every step is grounded in what is actually on their machine.
updated: 2026-12-07
---

# RuPro (RuFlo UI) — Student Setup & Diagnostic Guide

**Name note:** "RuPro", "ruPro", "RuotPro", and "RuFlo UI" all refer to the same paid commercial desktop/mobile workspace from Cognitum (`ai.ruflo.desktop`). Never correct the user's spelling — just help them smoothly.

## Step 0 — Run the Live Diagnostic First (Zero Guessing)

Always inspect the user's real machine state before giving advice:

```bash
npx ruvnet-brain --doctor --rupro
```

For machine-readable output:

```bash
npx ruvnet-brain --doctor --rupro --json
```

Read every `✓`, `!`, and `✗` line and walk the user through ONLY what is missing or broken.

## Step 1 — Host & Prerequisites

- **macOS:** RuPro desktop (`RuPro.app`) requires **Apple Silicon (arm64)**. On Intel Macs, report the limitation clearly instead of looping on install failures.
- **Presets (`rupro-setup`):**
  - `use`: `RuPro.app` + `claude` (recommended: `gh`) — best starting preset for students.
  - `agents`: `RuPro.app` + `claude` + `codex` + `gemini` (recommended: `gh`).
  - `develop`: Full source-build toolchain (`git`, Node `24.21.0`, `rust`, full `xcode`, and the RuPro repo's `desktop:doctor` check).
- **User-scope npm prefix:** RuPro Setup installs user-scope npm globals under `~/.rupro/npm` (never `sudo npm`). State and prerequisite cache live in `~/.rupro/setup/` (`prereqs.lock`, `receipts/`, `path.json`).

## Step 2 — Desktop App & Persistent Runtime

- **App bundle (macOS):** `/Applications/RuPro.app` (bundle identifier `ai.ruflo.desktop`).
- **Persistent runtime:** `~/Library/Application Support/ai.ruflo.desktop/runtime/` holds:
  - `runtime-state.json` and `listen-port.json` (live local server port & PID)
  - `macos-profile-volume-v1.json` (disk-volume witness)
  - `profile/` (workspace state, sleeping agent records, `agent-hooks/last-status.json`)
  - `server-errors.log` / `server-output.log`
- **Safety rule:** Closing the RuPro window does **not** stop the persistent runtime (so agent PTY terminals survive). Never kill a user's running terminal daemon casually to refresh the UI.
- If the diagnostic reports `profile_relocated` or `profile_volume_unverified`, guide the user to confirm re-enrollment inside RuPro rather than deleting their profile folder.

## Step 3 — Coding Agents & RuvNet Brain Wiring

1. Confirm at least one coding agent CLI is installed and on the login-shell `PATH` (`claude`, and optionally `codex`, `gemini`, `gh`).
2. Confirm `ruflo` and `ruvnet-brain` are healthy (`npx ruvnet-brain --doctor`).
3. Inside RuPro, **Getting Started → Quick Setups** writes a pinned MCP server entry (`ruflo-pinned`) into the project's `.mcp.json` before running `ruflo init --no-global --no-signup --no-skills-sh --no-plugin-install --no-codex-detect --no-mods`, so existing user configs stay untouched.
4. Always encourage students to click **Show dry run** before **Apply** — Quick Setups never overwrites a file edited on disk and supports reversible **Undo…** via saved receipts.

## Step 4 — Sign In & First Workspace

1. Open **RuPro** → choose **Sign in or create account** (opens Cognitum sign-in in the default browser; if nothing appears, check the default browser for an already-opened tab instead of clicking repeatedly).
2. Confirm the local RuFlo server connection (**Set up my connection → Connect & open workspace**).
3. Explain the crucial difference between the two workspace modes:
   - **Add a project:** Registers an existing local Git clone directly (shared files & branch).
   - **New Workspace:** Creates an isolated Git worktree on a new branch inside the managed workspaces folder so parallel agents never clobber each other's edits.

## Step 5 — Optional iPhone / iPad Pairing over Tailscale

1. Connect both the desktop and iPhone/iPad to the same Tailscale tailnet (allow TCP port `8789`, or the chosen RuPro port). Keep router port forwarding **OFF**.
2. In RuPro desktop: **Project settings → Phone access → Network → Private network**, select the exact Tailscale IPv4 address, and click **Enable phone access**.
3. Click **Pair phone** and scan the QR code (or paste the private `ruv://pair` link) inside RuPro on iOS/iPadOS.
   - **Current iOS workaround (until RuPro Mobile ships on public TestFlight, `ruflo-ui#1057`):** Install the free **Orca** app from the Apple App Store, click **Show pairing URL** in RuPro desktop, replace the `ruv://` or `ruflo://` prefix with `orca://`, and paste/scan that `orca://` link inside Orca → **Pair Desktop**.
4. Verify with Wi-Fi **off** (cellular + Tailscale on) by opening a workspace and confirming live terminal output. Never copy or screenshot private pairing links.

## Step 6 — Verification Before Finishing

Re-run `npx ruvnet-brain --doctor --rupro` after setup changes and confirm every required check for the student's chosen preset is green (`✓`). Ground any deeper RuPro questions with `search_ruvnet({ query: "RuPro ..." })`.
