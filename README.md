# Genesis AI Studio

Windows 本地客户端入口：用一个网页窗口管理本机的 Quorum 组织（AICompany）、
打开 QuorumChat 讨论室，并用 Codex App Server 做普通对话。

本机地址 `http://127.0.0.1:3847`。双击 `启动 Genesis.cmd` 启动，使用期间保持窗口开着。

## 组成

| 文件 | 作用 |
|---|---|
| `server.mjs` | 本地 HTTP 服务，转发 Quorum、Codex、讨论室请求 |
| `studio.html` | 单页界面（对话、组织工作台、账户与额度） |
| `engine.mjs` | Codex App Server 会话管理 |
| `planner.mjs` | 组织指令解析与计划生成 |
| `worker.mjs` | 员工任务执行与回传 |
| `graph.mjs` | 组织关系图存储（SQLite） |
| `discussion.mjs` | 讨论室多模型评议 |
| `profiles.mjs` | 员工 profile 管理 |
| `employee-relay.mjs` | 员工调用转发 |
| `call-ledger.mjs` | 调用记账 |
| `relay-usage.mjs` | 中转站额度查询 |
| `algora-scout.mjs` | 外部任务源扫描 |
| `harness.mjs` | 子进程与路径工具 |
| `net.mjs` | 带代理的 fetch 封装 |

## 依赖

- Node.js（已安装即可，无构建步骤）
- Quorum CLI（组织工作台，默认 `127.0.0.1:3000`）
- QuorumChat 前后端（讨论室，默认 `127.0.0.1:5173`）
- Codex CLI（普通对话）

```bash
npm install          # 只装 undici 一个依赖
```

## 环境变量

| 变量 | 默认 | 说明 |
|---|---|---|
| `RELAY_ORIGIN` | `https://relay.example.com` | OpenAI 兼容中转站地址，用于额度查询 |
| `GENESIS_DATA` | `%LOCALAPPDATA%\GenesisAIStudio` | 运行时数据目录 |
| `GENESIS_CODEX` | — | Codex 可执行文件路径 |
| `GENESIS_NO_AUTOSTART` | — | 设为任意值则跳过启动时自动拉起 Quorum |
| `COMPANY_CLAUDE_BIN` | — | Claude CLI 路径 |
| `COMPANY_ALGORA_PROXY` | — | 扫描外部任务源时使用的代理 |
| `QUORUM_DASHBOARD_SECRET` | — | 组织开启控制密钥时需要 |

密钥不在本仓库中。Codex 授权、API Key 均保存在
`%LOCALAPPDATA%\GenesisAIStudio\` 与 `%APPDATA%` 下，不进版本控制。

## 使用

- **对话**：选模型与推理强度。选第二模型时，首位先答、第二位评议，一次会商消耗两次额度。
- **组织工作台**：连 `127.0.0.1:3000`，展示组织状态、预算、员工、任务、会议、审批、文件与日志。提交指令交给正在运行的 Quorum。
- **账户与额度**：获取 ChatGPT 登录链接，刷新登录状态。Genesis 单独保存 Codex 授权，位于 `%LOCALAPPDATA%\GenesisAIStudio\codex`。
- **附件**：仅支持 128 KB 以内 UTF-8 文本。

## 当前范围

- 普通对话走 Codex App Server 的 ChatGPT 授权，只读沙箱，关闭网页搜索与提权审批
- Quorum 0.4.3 接口支持查看员工、向组织或员工发指令、处理请求；没有雇用/解雇/暂停/恢复的按钮
- 暂不支持 PDF、Word、图片附件、跨供应商会商、手机访问、安装程序

## 说明

`dsh-chat.patch.yml` 是 DSH 侧的会话补丁，把该会话的工具面压到最小（关闭 bash、fs、
subagent、workflow、web 等），只保留聊天能力。用于把「纯对话」和「能动手」两种用途分开。
