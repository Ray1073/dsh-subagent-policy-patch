# dsh-subagent-policy-patch

给**已有的 DeepSeek Harness 会话**补上子代理模型授权（`subagent/model-selection-policy` 事件），让老会话也能派新配置的子代理模型。

> 适用场景：在 DSH 里配了本地模型（或别的 provider）当子代理，但老会话派子代理时报
> `child LLM route "provider/model" is not allowed for this Session`。
> 也适用于**后来新增了模型**（比如接了新 provider），想让老会话用上的情况。

## 快速开始（Windows，拖一下就行）

> **大多数人只需要这三步：退出 DSH → 拖文件 → 打开 DSH。**

1. **完全退出 DeepSeek Harness**——右下角托盘图标右键退出，不能只关窗口
2. 找到要补的会话文件 `session.v4.jsonl.zstd`，**拖到 `patch-subagent.bat` 上**松手
3. 看到 `Done` 后重新打开 DSH，进那个会话派子代理

`patch-subagent.bat` 会自己做完剩下的：检查 DSH 是否真的退出了、备份原文件、自动找 node、自动从 DSH 配置读模型列表。

出问题它会在改文件之前停下并说明原因，不会乱动会话。

## 问题

DSH 的子代理模型授权（允许哪些 `provider/model`）是在**新建会话**时写进会话日志的，而且 **DSH 只认会话里的第一条授权事件，后面的同类事件一律忽略**。所以：

- 老会话里没有这条事件 → 派子代理被拒
- 老会话里有旧的事件（不含新模型）→ 即使设置页配好了新的 `allowedModels`，派新模型照样被拒，**往末尾追加新事件也没用**

## 原理

DSH 的会话文件 `session.v4.jsonl.zstd` 是**几百个独立 zstd 小帧拼接的 jsonl**，每帧带内容校验和，DSH 加载时逐帧校验。任何「整文件解压重压成单帧」的改法都会因结构/校验和不符被 DSH 拒载（表现为会话直接消失）。

本工具做的事：

1. 按 zstd 帧头规范（RFC 8878）逐帧定位边界，逐帧解压，拼出完整事件流
2. 找**第一条** `subagent/model-selection-policy` 事件：
   - **有** → 改写它的 `allowedModels`，**只重压它所在的那一个小帧**（带校验和，与 DSH 写入参数一致），其余帧字节原样保留
   - **没有** → 取全局最后事件的 `seq+1` 构造新事件，压成带校验和的新帧追加到末尾
3. 打印帧数/事件数供核对；`--dry-run` 只演算不写入

DSH 重新打开会话时逐帧校验全部通过，读到的第一条授权就是新列表。

## 文件

| 文件 | 用途 |
|---|---|
| **`patch-subagent.bat`** | **⭐ Windows 推荐：把会话文件拖上去就行**（自动备份、检查 DSH 已退出、自动找 node） |
| `patch-subagent-policy.mjs` | 主补丁脚本（跨平台，Node） |
| `find-node.ps1` | bat 的辅助脚本：自动找 node（NODE_EXE → PATH → 注册表里的 DSH 安装位置） |
| `check-session-policy.mjs` | 检查某个会话里有没有这条事件（补完确认用） |
| `show-session-tail.mjs` | 看会话 id、创建时间、最后几条用户消息（确认拖的是不是要补的那个会话） |

## 用法

### 命令行（任意平台）

```bash
node patch-subagent-policy.mjs <session.v4.jsonl.zstd> [provider/model,...] [--dry-run]
```

例子：

```bash
node patch-subagent-policy.mjs "C:\Users\you\.dsh\sessions\<工作区>\<会话id>\session.v4.jsonl.zstd"
```

第二个参数可以省略：省略时脚本自动从本机 DSH 的 `~/.dsh/profiles/*/cordis.patch.yml` 里读 `subagent-model-selection-settings` 的 `allowedModels`（也就是你在 DSH 设置里配的子代理模型），读到什么补什么。

想手动指定就传，多个用逗号分隔：

```bash
node patch-subagent-policy.mjs <会话文件> llama/qwen3.5-9b,llama/qwen3.5-0.8b
```

`provider/model` 就是报错信息里 `child LLM route "..."` 引号中的那一段。`--dry-run` 只打印要写什么，不改文件。

### Windows 拖拽

1. **完全退出 DSH**（托盘图标也要退）——DSH 运行时会继续写日志，seq 会撞
2. 把 `session.v4.jsonl.zstd` 拖到 `patch-subagent.bat` 上
3. 拖拽只传文件本身，模型列表自动从 DSH 配置读取；要覆盖就改用命令行，或改 bat 里传参的那一行
4. 看到 `Done` 后重新打开 DSH

bat 会先把原文件备份成 `.bak`（已有 `.bak` 时用 `.bak2`、`.bak3`），备份失败就中止，不动原文件。

## 验证

```bash
node check-session-policy.mjs <session.v4.jsonl.zstd>
```

会打印 `policy events:` 和内容；**看第一条**是不是新列表（后面的同类事件 DSH 不认）。

想确认拖的是哪个会话：

```bash
node show-session-tail.mjs <session.v4.jsonl.zstd>
```

会显示会话 id、创建时间、工作目录和最后三条用户消息。

## 注意与风险

- **必须先完全退出 DSH**：运行中它还在追加事件，补进去的 seq 会和之后它自己写的撞上
- **先备份**：bat 自动做；手动跑脚本的话自己 `copy` 一份
- **改动最小化**：有旧授权事件时只重压那一个小帧，其余帧字节不动；没有时纯追加。回滚 = 把 `.bak` 还原回去
- **不要整文件重压**：DSH 逐帧校验内容和校验和，单帧大压缩包会被拒载、会话在列表里消失（本项目早期版本踩过这坑，已修复）
- 只对**老会话**需要；新建的会话自带这条事件
- 文件格式是 DSH 的 `v4`；DSH 大版本升级后格式可能变，脚本不认就停手，别硬改
- 会话文件路径在 `~/.dsh/sessions/<工作区目录名>/session-<id>/session.v4.jsonl.zstd`

## 环境要求

- Node.js **22.15+**（用到 `zlib.zstdCompressSync` / `zstdDecompressSync`）或 24+
- 没有 Node 的话，DSH Desktop 自带一份：`<DSH 安装目录>\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`；bat 支持通过 `NODE_EXE` 环境变量指定，或直接用命令行跑脚本

## 为什么发出来

DSH 里把本地小模型当子代理挺常用，但「老会话补授权」这件事没有现成入口，只能手动改会话日志。这个工具把流程做成了几步：备份、检查 DSH 已退出、改写/追加事件、验证。

## 变更记录

- **2026-12-12 v2**：修复两个关键 bug——① DSH 只认第一条授权事件，旧版往末尾追加对「已有旧授权的会话」无效，现改为定位并改写第一条；② 会话文件是带校验和的多帧拼接，旧版只解最后一帧导致 seq 过时，且中途一版整文件重压导致 DSH 拒载，现按 RFC 8878 逐帧定位、只重压目标小帧（带校验和），其余帧原样保留。
- 2026-12-09 v1：初版，末尾追加式（仅适用于从未有过授权事件的会话）。

## License

GPL-3.0. Copyright (C) 2026 Ray1073.
