# codex-deepseek-delegator

**打通 DeepSeek Harness 与 Codex 的端到端桥梁 —— An end-to-end bridge between OpenAI Codex and the official local DeepSeek Harness.**

> **Codex plans and reviews; DeepSeek Harness executes visibly in a real workspace; completion wakes Codex automatically.**
> **Codex 负责规划与审查；DeepSeek Harness 在真实工作区中可见地执行；执行完成时自动唤醒 Codex 继续审查。**

This is **unofficial tooling**. It lets **OpenAI Codex** delegate a text-only coding task to the **official local DeepSeek Harness** as a real, visible sidebar workspace session, then automatically resumes the originating Codex task for review when the Harness finishes or needs user attention.

本项目**不是官方项目**。它让 OpenAI Codex 将纯文本编码任务委派给官方本地 DeepSeek Harness，以真实可见的侧边栏工作区会话执行；当 Harness 完成执行或需要用户注意时，自动唤醒发起方的 Codex 任务进行审查。

## 非官方声明 / Unofficial Notice

**本项目与 OpenAI、DeepSeek 均无关联，未获其认可、支持或背书。** "Codex" 与 "DeepSeek Harness" 分别为其各自所有者的商标，此处仅用于描述互操作性。**This project is not affiliated with, endorsed by, or related to OpenAI or DeepSeek.** "Codex" and "DeepSeek Harness" are trademarks of their respective owners and are referenced only to describe interoperability.

## 特性 / Features

- **端到端闭环 / End-to-end loop**：Codex 规划任务 → DeepSeek Harness 在真实工作区可见执行 → 完成时自动唤醒 Codex 审查。Codex plans → Harness executes visibly → Codex reviews on completion.
- **官方本地 Harness RPC / Official local Harness RPC**：仅与本机 `http://127.0.0.1:3080/api` 通信，不接触公开模型 API，不做浏览器自动化。
- **默认模型选择 / Default model selection**：每个新委派会话在首次提示前显式调用官方 `session.selectModel`，默认 `deepseek-official` / `deepseek-v4-flash` / `high`（除非用户显式覆盖）。
- **会话中途不换模型 / No mid-session switches**：`continue` 等后续请求复用同一会话的既有选择，绝不切换模型或推理强度；更改选择必须新建会话。
- **纯文本多模态交接 / Text-only multimodal handoff**：图片/音视频先在 Codex 侧分析为 `CODEX MULTIMODAL ANALYSIS` 文本，媒体原件保留给 Codex 最终审查。
- **后台状态与 SQLite 映射 / Background state and SQLite mapping**：记录 `Codex task id ↔ bridge job id ↔ Harness workspace/session id`。
- **简单/完整两种审查模式 / Simple or full Codex review**；自动唤醒的审查轮绝不自动批准、默认禁用网络。

## 架构 / Architecture

```
Codex skill (this repo)
  codex-deepseek-delegator/  ->  scripts/harness_bridge.ps1  ->  harness_bridge.mjs
                                                                     |  submits task
                                                                  Harness RPC  http://127.0.0.1:3080/api
                                                                     |  creates workspace + session, selects model,
                                                                     |  prompts it
                                                                  DeepSeek Harness (a real visible session)
                                                                     |
                                           monitor polls session state (turn/end, attention)
                                                                     |
                               starts `codex app-server` and resumes the origin Codex thread
                                                                     |
                                          Codex reviews / handles attention / no auto-approval
```

- **Codex 技能 / Codex skill**（`codex-deepseek-delegator/`）是编排器：写入任务文件、经桥接器提交给 Harness，并回报结果。
- **DeepSeek 伴生技能 / DeepSeek companion skill**（`codex-delegated-task/`）是运行在 Harness 内部的纯文本指令集：把 `CODEX MULTIMODAL ANALYSIS` 视为唯一媒体证据、遵守允许路径、执行验收命令、以固定标题输出报告。
- **桥接器 / Bridge**（`scripts/harness_bridge.*`）只与 Harness RPC 通信，不持有模型或浏览器自动化，并用 SQLite 维护 `Codex task id <-> bridge job id <-> Harness workspace/session id` 映射。

## 模型选择 / Model Selection

- **新会话默认 / New sessions default to**：`provider=deepseek-official`，`model=deepseek-v4-flash`，`reasoningEffort=high`。桥接器在**首次 `session.prompt` 之前**调用官方 `session.selectModel` RPC 应用该选择（对应 `deepseek-v4-flash` 适配器支持的 `off` / `high` / `max` 三档推理强度，默认 `high`）。
- **显式覆盖 / Explicit overrides**：仅当用户明确要求时，通过命令行 `-Provider`、`-Model`、`-ReasoningEffort`（对应 `--provider`、`--model`、`--reasoning-effort`）覆盖默认值。
- **后续请求不切换 / Follow-ups never switch**：`continue` 等后续提示复用同一会话既有选择，**绝不**中途切换模型或推理强度；需要更改选择时，必须新建一个会话（新委派或新 `submit`）。
- 每个任务记录既保存**请求的选择**（`modelSelectionRequested`），也保存 Harness 实际应用的**选择结果**（`modelSelection`），便于审计。

## 环境要求 / Prerequisites

- Windows 10/11，**Node.js 24+**（桥接器使用 `node:sqlite` 与全局 `WebSocket`）。
- 本地 **DeepSeek Harness** 实例，RPC 位于 `http://127.0.0.1:3080/api`（默认）。
- 已安装 **OpenAI Codex CLI**，以便自动唤醒步骤使用 `codex app-server --listen stdio://`。
- 仅运行 mock 测试时需要 `ws` npm 包（用于 mock Harness websocket）。它不随仓库提供；已在 `package.json` 声明为 devDependency，运行测试前 `npm install` 即可。

## 安装 / Installation

安装 **Codex 技能**：将 Codex 技能目录指向 `codex-deepseek-delegator/`：

```
codex-deepseek-delegator/
├── SKILL.md            # skill entry point
├── agents/openai.yaml  # agent-side agent configuration
└── scripts/            # bridge scripts referenced by SKILL.md
```

安装 **DeepSeek 伴生技能**：将 `codex-delegated-task/` 放到 Harness 加载技能的位置（例如 `~/.agents/skills/`），使"use the codex-delegated-task skill if available"之类的委派提示能被识别。

> 本仓库不提交任何随附依赖。请勿把 `node_modules/` 目录复制进本仓库。

## 命令 / Commands (Windows PowerShell)

在 Codex 任务内，技能会运行桥接器提交命令，例如：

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

诊断 / 恢复命令：

```powershell
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" status    -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" lookup    -CodexThreadId "<codex-task-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" result    -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" wait      -JobId "<job-id>"
powershell -ExecutionPolicy Bypass -File "<skill>/scripts/harness_bridge.ps1" continue  -SessionId "<session-id>" -TaskFile "<correction-file>"
```

`submit` 需要 `CODEX_THREAD_ID` 或 `-CodexThreadId`（桥接器要唤醒所属任务）。`-NoBackground` 仅用于测试；`-NoWake` 仅在用户明确要求"Harness 执行但不自动唤醒 Codex 审查"时使用。

## SQLite 映射 / SQLite Mapping

状态存放在配置的 Harness 主目录下（默认 `%USERPROFILE%\Documents\DeepSeek-Harness`）：

- `bridge/bridge.sqlite3` — `delegated_jobs` 表把 `job_id`（桥接器作业 UUID）映射到 `codex_thread_id`、`harness_workspace_id`、`harness_session_id`，外加项目路径、标题、`status`、`review_mode`、时间戳与 JSON 载荷快照。
- `bridge/jobs/<job-id>.json` — 可读的逐作业 JSON 快照，即使 SQLite 丢失也保留。

这些是**运行时状态**而非源码，已被 `.gitignore` 排除，永远不会提交。

## 多模态边界 / Multimodal Boundary

本工作流**仅文本**。桥接器从不转发图片、音频、视频或二进制/base64 附件。媒体先在 Codex 侧分析，把转写结果写入任务文件中的 `CODEX MULTIMODAL ANALYSIS`；原始媒体保留给 Codex 最终审查。DeepSeek 伴生技能指示 Harness 只依赖该分析，并把不确定的证据标记出来供审查。

## 安全模型 / Security Model

- 桥接器只与本机 `http://127.0.0.1:3080/api` 通信——绝不访问公开模型 API，也绝不使用浏览器自动化。
- Harness 运行在 `workspace-write`。安装、联网、删除与项目外写入**不会**被自动批准。
- 桥接器唤醒 Codex 时，审查轮使用 `approvalPolicy: "never"` 与 `networkAccess: false`。Codex 只会被告知注意信号（审批/提问），绝不自动回答或批准。
- 本仓库不含任何凭据、API 密钥、令牌、会话日志或数据库内容；任何机密都属于你的本地运行时，由 `.gitignore` 覆盖。
- 代码中出现的敏感或机器相关值（线程 id、作业 id、绝对主目录、mock 标识符）均为占位符，须在运行时提供。

## 本地冒烟测试 / Local Smoke Tests (no model / no real API)

mock 测试在不使用真实模型、不连接真实 Codex App Server 的情况下端到端验证桥接器协议：一个 mock Harness HTTP+WebSocket 服务器与一个 mock Codex App Server 模拟两端。

```powershell
powershell -ExecutionPolicy Bypass -Command "npm install ws"   # 一次性：mock websocket 的 dev dependency
node tests/run_tests.mjs                                        # 运行 complete + attention + override 场景
```

三个场景：`complete`（Harness 完成，桥接器唤醒 Codex 并回报完成）、`attention`（Harness 提问，桥接器携带注意信号唤醒 Codex）、`override`（显式 `-Provider/-Model/-ReasoningEffort` 覆盖默认选择）。测试断言：状态迁移、SQLite id 映射、`lookup`、Codex App Server 生命周期、`session.selectModel` 必须先于首次 `session.prompt` 且载荷正确、默认选择为 `deepseek-official / deepseek-v4-flash / high`、显式覆盖生效、审查轮绝不自动批准且始终禁用网络。临时输出写入 `tests/.tmp/`，已被 git 忽略。

## License / 许可

MIT — 见 [LICENSE](LICENSE)。Copyright (c) 2026 Han.
