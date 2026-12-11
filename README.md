# dsh-subagent-policy-patch

给**已有的 DeepSeek Harness 会话**补一条 `subagent/model-selection-policy` 事件，让老会话也能派子代理。

> 适用场景：在 DSH 里配了本地模型（或别的 provider）当子代理，但老会话派子代理时报
> `child LLM route "provider/model" is not allowed for this Session`。

## 快速开始（Windows，拖一下就行）

> **大多数人只需要这三步：退出 DSH → 拖文件 → 打开 DSH。**

1. **完全退出 DeepSeek Harness**——右下角托盘图标右键退出，不能只关窗口
2. 找到要补的会话文件 `session.v4.jsonl.zstd`，**拖到 `patch-subagent.bat` 上**松手
3. 看到 `Done` 后重新打开 DSH，进那个会话派子代理

`patch-subagent.bat` 会自己做完剩下的：检查 DSH 是否真的退出了、备份原文件、自动找 node、自动从 DSH 配置读模型列表。

出问题它会在改文件之前停下并说明原因，不会乱动会话。

## 问题

DSH 的子代理模型授权（允许哪些 `provider/model`）是在**新建会话**时写进会话日志的。老会话里没有这条事件，即使设置页里已经配好了 `allowedModels`，派子代理照样被拒。

## 原理

DSH 的会话文件 `session.v4.jsonl.zstd` 是**多帧 zstd 拼接的 jsonl**（不是单个压缩包）。

本工具做的事：

1. 扫描文件里的 zstd 帧魔数（`28 B5 2F FD`），找到最后一帧
2. 解出最后一帧，读最后一个事件的 `seq`
3. 构造 `{"type":"subagent/model-selection-policy","seq":<seq+1>,"time":…,"data":{"allowedModels":[…]}}`
4. 压成一帧，追加到文件末尾

DSH 重新打开会话时按顺序读所有事件，就有授权了。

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

会打印 `policy events:` 和内容；补上了就有。

想确认拖的是哪个会话：

```bash
node show-session-tail.mjs <session.v4.jsonl.zstd>
```

会显示会话 id、创建时间、工作目录和最后三条用户消息。

## 注意与风险

- **必须先完全退出 DSH**：运行中它还在追加事件，补进去的 seq 会和之后它自己写的撞上
- **先备份**：bat 自动做；手动跑脚本的话自己 `copy` 一份
- **只追加、不改已有内容**：回滚 = 把 `.bak` 还原回去
- 只对**老会话**需要；新建的会话自带这条事件
- 文件格式是 DSH 的 `v4`；DSH 大版本升级后格式可能变，脚本不认就停手，别硬改
- 会话文件路径在 `~/.dsh/sessions/<工作区目录名>/session-<id>/session.v4.jsonl.zstd`

## 环境要求

- Node.js **22.15+**（用到 `zlib.zstdCompressSync` / `zstdDecompressSync`）或 24+
- 没有 Node 的话，DSH Desktop 自带一份：`<DSH 安装目录>\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`；bat 支持通过 `NODE_EXE` 环境变量指定，或直接用命令行跑脚本

## 为什么发出来

DSH 里把本地小模型当子代理挺常用，但「老会话补授权」这件事没有现成入口，只能手动改会话日志。这个工具把流程做成了几步：备份、检查 DSH 已退出、追加事件、验证。

## License

GPL-3.0. Copyright (C) 2026 Ray1073.
