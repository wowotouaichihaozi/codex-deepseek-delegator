---
name: codex-deepseek-delegator
description: Delegate a Codex-planned coding task to the official local DeepSeek Harness as a real visible workspace session, then end the Codex turn and automatically resume it through Codex App Server when Harness finishes or needs user attention. 把 Codex 规划好的编码任务委派给官方本地 DeepSeek Harness，以真实可见的工作区会话执行；任务完成或需要用户注意时自动唤醒 Codex 继续审查。Use only when the user explicitly invokes this skill and supplies an absolute local project directory. Supports text-only multimodal handoff, background task state, simple/full Codex review, and corrections in the same Harness session.
---

# Delegate To DeepSeek Harness

Use `scripts/harness_bridge.ps1`. It talks to the official Harness RPC at `http://127.0.0.1:3080/api`; do not substitute a model API, hidden ACP session, or browser automation.

## Preconditions

- Require explicit user invocation and an absolute existing project directory.
- Default to `simple` review; use `full` for high-risk or explicitly requested validation.
- Keep Harness at `workspace-write`. Never auto-approve installation, network, deletion, or project-external writes.
- Require `CODEX_THREAD_ID` or pass `-CodexThreadId` so the background bridge can resume the originating task.
- Default every new delegated session to `deepseek-official` / `deepseek-v4-flash` / `high`. Override `-Provider`, `-Model`, or `-ReasoningEffort` only when the user explicitly requests another selection. Never switch model or reasoning effort during `continue`; create a new session when a selection change is required.

## Media Boundary

DeepSeek is text-only in this workflow. Never forward images, audio, video, binary attachments, or base64 media.

Analyze media in Codex first. Put the relevant transcription, dimensions, coordinates, visual facts, uncertainty, and acceptance criteria under `CODEX MULTIMODAL ANALYSIS`. Retain original media for final Codex review.

## Workflow

1. Inspect the project and create a UTF-8 task file containing:
   - objective and current project facts;
   - Codex multimodal analysis, or `None`;
   - allowed paths and prohibited actions;
   - implementation requirements;
   - acceptance commands and expected results;
   - requested `simple` or `full` review.
2. Submit once:

   ```powershell
   powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" submit `
     -ProjectPath "<absolute-project-path>" `
     -TaskFile "<absolute-task-file>" `
     -Title "<short title>" `
     -Provider deepseek-official `
     -Model deepseek-v4-flash `
     -ReasoningEffort high `
     -ReviewMode simple
   ```

   `submit` reuses or adds the Harness workspace, creates a real sidebar session, prompts it, writes `Codex task ID <-> bridge job ID <-> Harness workspace/session ID` to `DeepSeek-Harness/bridge/bridge.sqlite3`, keeps a readable JSON snapshot under `bridge/jobs`, and starts a hidden background monitor. Preserve `jobId` and `sessionId`.
3. When a Codex browser-panel tool is available, request the Harness URL in the current task's right panel. Treat `queued` as pending, not displayed. Do not use browser-control tools merely to open the panel.
4. Tell the user the Harness task was accepted, then end the current Codex turn. Do not run foreground polling.
5. The monitor detects Harness `turn/end`. It starts `codex app-server`, calls `thread/resume`, then `turn/start` with the completion report and a restricted review prompt. It keeps the connection alive through `turn/completed`.
6. If Harness requests approval or asks a question, the monitor resumes Codex with the exact interaction. Never answer or approve it automatically.
7. In the resumed turn, inspect actual changes and run the requested validation. Send corrections with `continue` to the same session.

## Commands

Use these only for diagnostics, recovery, or corrections:

```powershell
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" status -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" lookup -CodexThreadId "<codex-task-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" result -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" wait -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" continue -SessionId "<session-id>" -TaskFile "<correction-file>"
```

Use `-NoBackground` only for tests. Use `-NoWake` only when the user explicitly wants Harness execution without automatic Codex review.

## Review

- `simple`: inspect the focused diff, run task-specific checks, and verify reported risks.
- `full`: inspect all relevant changes, run applicable tests/build/lint plus task checks, and repeat all required media validation in Codex.

Leave the Harness page and sidebar session intact. A skill cannot resize Codex itself; use the host-provided panel action only when available and report its returned status accurately.
