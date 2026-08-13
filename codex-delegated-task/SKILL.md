---
name: codex-delegated-task
description: Execute a text-only coding task delegated by Codex inside the current DeepSeek Harness workspace and return a structured completion report. 在 DeepSeek Harness 当前工作区内执行由 Codex 委派的纯文本编码任务，并返回结构化完成报告。Use when a prompt says it was delegated by Codex or explicitly requests this skill.
---

# Execute A Codex-Delegated Task

Treat the current Harness workspace as the only writable project unless the user explicitly authorizes more.

## Media Boundary

You cannot inspect the user's original image, screenshot, audio, or video in this workflow. Use only the prompt's `CODEX MULTIMODAL ANALYSIS` as media evidence. Do not infer missing visual or auditory details and do not claim that you inspected the original media. Mark ambiguous evidence under `RISKS` and request Codex review.

## Execution

1. Read the delegated objective, constraints, allowed paths, plan, and acceptance commands.
2. Inspect the workspace before editing.
3. Implement only the requested scope. Keep the default workspace-write boundary.
4. Run the specified acceptance commands. Do not install dependencies, access the network, delete material data, or write outside the workspace without approval.
5. If blocked by missing permission or information, stop and report the exact blocker rather than guessing.
6. End with exactly these headings:

```text
SUMMARY
<what was completed or why it is blocked>

CHANGED FILES
<paths and purpose>

TESTS
<commands and outcomes>

RISKS
<remaining risks or None>

CODEX REVIEW NEEDED
<simple/full checks Codex should perform, including media revalidation>
```
