# dsh-auto-retry

DeepSeek Harness（DSH）桌面端插件：**任务出错后，按对话单独配置的延迟自动重试**。

出错（`turn/end` 原因为 `error`）时，宿主等一段时间，然后以普通用户消息的形式往同一个会话里发一句「继续完成任务」——和你在输入框里手动打字走的是同一条路（`agent.followup()`），不是注入/伪装成工具调用。

## 功能

- **入口在会话头部**：对话标题栏右侧多一个圆形箭头按钮（和官方「定时任务」按钮同一排）。启用后按钮变蓝，等待重试时右上角有一个小黄点。
- **每个对话独立配置**：配置存在宿主侧的 `$DSH_HOME/auto-retry/config.json`，按 session id 记录。刷新页面、切换对话、重启不丢；在 A 对话里启用的策略不会影响 B 对话。
- **重试在宿主执行**：定时器跑在宿主，不依赖页面是否打开——你切到别的对话、把窗口最小化，它照样会到点续上。
- **次数上限**：默认最多 3 次。连续失败到上限就停下，状态行提示「已达到最大重试次数」，等你处理。
- **人一插手中断**：你自己在输入框发一句话，或会话里已经开始了新的一轮（`turn/start`），挂着的重试自动取消、计数清零——不会跟你抢。
- **一次成功就清零**：`turn/end` 原因为 `completed` 时重试计数归零。
- **子代理会话忽略**：`origin: subagent` / `delegationDepth > 0` 的会话不参与重试。

## 安装

```bash
cd ~/.dsh/profiles/desktop
# 1) 依赖 + bundle 列表（两处都要加，缺一不可）
#    dependencies:      "dsh-auto-retry": "link:E:/deepseek-harness/dsh-auto-retry"
#    dsh.profile.bundles 里追加 "dsh-auto-retry"
# 2) 建软链接
ln -s /e/deepseek-harness/dsh-auto-retry node_modules/dsh-auto-retry
```

然后**重启 DeepSeek Harness**（新增 bundle 层不会热加载）。

自检（宿主起来之后）：

```bash
curl "http://127.0.0.1:<端口>/api/dsh-auto-retry/state?session=<任意会话id>"
# {"ok":true,"version":"0.1.0","enabled":false,"delaySec":60,...}
```

端口就是桌面端 Web 视图实际监听的端口（可在设置 → 开发者工具里看到）。

## 使用

1. 打开任意一个对话。
2. 点标题栏右侧的圆形箭头按钮。
3. 打开「出错自动重试」开关，按需改延迟 / 最多重试次数 / 发送内容。
4. 关闭面板即可，配置即时生效（输入有 350ms 防抖，写完回读）。

面板里还有两个按钮：

| 按钮 | 作用 |
| --- | --- |
| 停止等待 | 取消当前挂着的这次重试（配置保留） |
| 立即重试 | 不等延迟，马上发一次（用来验证配置对不对） |

## 默认值

| 配置 | 默认 | 范围 |
| --- | --- | --- |
| `enabled` | `false` | 每个对话默认关闭，需要显式打开 |
| `delaySec` | `60` | 1–3600 秒 |
| `maxAttempts` | `3` | 1–50 次 |
| `message` | `继续完成任务` | 最长 500 字 |

## 实现要点

- **宿主半**（`lib/index.js`）：监听 `session/event` 的 `turn/end` / `turn/start` / `user/message`；状态机 + 每会话定时器；注册三条同源 HTTP 路由（`/api/dsh-auto-retry/{state,config,action}`，只接受 loopback + 同源请求）。
- **Web 半**（`lib/client.js`）：注册到 `conversation.session.header.utilities` 槽位（session 作用域，`PropsRuntime` 自带 `sessionId`）；配置面板通过 same-origin `fetch` 读写宿主，面板打开时 1.2s 轮询一次状态。
- **零运行时依赖**：用户消息按 `UserMessage` 的文档结构手工构造（`{ id, role, content, source }`），因此不需要从 link 目录里解析 `@deepseek-ai/dsh-llm`。

## 已知限制

- 重试定时器是**进程内**的：宿主重启后，还没到点的重试不会恢复（配置本身会保留）。
- 会话必须还在宿主里活着（有 live agent）才能续上；已经归档/关闭的会话会记一条 `no-agent`，不会重试。
- 只在 `reason.kind === "error"` 时触发；`aborted` / `interrupted` / `max-tokens` 不触发。
- 路由只接受 loopback 同源请求；通过 `dsh-remote` 从局域网访问时，面板会显示「宿主接口不可用」（重试本身仍在宿主正常运行）。

## 测试

```bash
node --test "test/*.test.mjs"
```

19 项：配置归一化、状态机（布防/触发/上限/清零/人工打断/立即重试/改延迟重挂）、HTTP 层（三条路由、缺 session、跨站拒绝、配置写入后驱动引擎）。
