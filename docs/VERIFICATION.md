# 验证记录

本页说明 Local2Open 当前版本**实际验证了什么、没有验证什么**。报告与截图保存在仓库内，均可独立检查；第三方凭据、账号与合成 token 不属于公开证据。

## 当前结果（v1.1.0，2026-12-29）

| 检查 | 环境 / 对象 | 结果 | 证据 |
| --- | --- | --- | --- |
| `npm test` | Windows x64，Node.js 26.15.1 | 83 项通过，0 失败 | 本次发布前复跑 |
| `npm run check` | 同上 | 通过 | 本次发布前复跑 |
| 真实 Cloudflare Quick 公网往返 | `cloudflared 2026.12.2`，2026-12-24 | HTTP 200 含演示标记；停止后 530 且无标记 | [`live-smoke.json`](verification/live-smoke.json)、[日志](verification/live-smoke.log) |
| 真实 Chrome Quick 界面基线 | Chrome，2026-12-24 | 15 项通过 | [`ui-smoke.json`](verification/ui-smoke.json)、[日志](verification/ui-smoke.log) |
| cpolar 真实客户端 + Chrome | 官方 `cpolar 3.3.12`，合成无效 token，2026-12-29 | 18/18 项通过 | [`cpolar-ui-smoke.json`](verification/cpolar-ui-smoke.json) |
| NATAPP 真实客户端 + Chrome | 官方 `natapp 3.0.6`，合成无效 token，2026-12-29 | 18/18 项通过 | [`natapp-ui-smoke.json`](verification/natapp-ui-smoke.json) |
| 一键后台脚本实机 | Windows x64 的 `.cmd`，2026-12-29 | start / status / restart / stop 生命周期通过 | 实机终端与隔离自动测试 |

## 自动测试覆盖

83 项 `node:test` 测试，无第三方测试依赖。主要覆盖：

- **隧道生命周期**：本机连通性校验、空闲/准备/启动/在线/停止/错误状态、真实日志在线信号、最多两次重连、超时、停止与代次保护、进程树清理与过期回调不复活。
- **客户端准备**：cloudflared 官方 Release 下载、版本检查、安装；cpolar ZIP 条目、CRC、版本校验、临时 YAML 生成与删除、取消下载或校验；NATAPP 只探测本地客户端、不请求或执行远程安装脚本。
- **凭据与注入**：目标、邮箱、Tunnel Token、公开主机名、Authtoken 校验；命令行不经过 shell；日志、状态与报告脱敏；拒绝把控制台自身作为目标。
- **控制台**：仅回环绑定、一次性 fragment 密钥单次兑换与限流、`HttpOnly`/`SameSite=Strict` 会话、同源与 JSON 媒体类型校验、CSP 与安全响应头、静态路径越界拒绝、窄屏页面与可切换输入遮罩。
- **后台控制**：`.run/operation.lock` 串行化、并发启动幂等、健康接口暂不响应时不误删存活状态、过期状态清理、重启更换 PID/origin/一次性地址与旧地址失效、停止清理、Windows/POSIX 包装脚本可调用。

自动测试中的部分进程、网络或浏览器边界使用明确替身；它们证明代码路径与防护逻辑，不等同于对应真实第三方账号的端到端验证。

## Cloudflare Quick 真实公网

`npm run smoke` 会启动仓内演示站点与临时控制台，经控制台 API 建立真实 Quick Tunnel。2026-12-24 的报告显示：

- 状态从 `idle → starting → online`，取得真实 `https://*.trycloudflare.com` 地址（启动约 10.5 秒，具体随机地址见报告）；
- 从公网 `GET` 演示页返回 **200**，收到只有本项目演示页包含的标记；
- 通过控制台停止后回到 `idle`；
- 再访问旧公网地址返回 **530**，不再包含演示标记，证明入口确实被收回。

该次客户端为标准 `cloudflared 2026.12.2`。验证日志与报告只包含临时地址和本机临时端口，不包含 Tunnel Token 或登录密钥。Cloudflare 的临时隧道可能受网络、限流或自身策略影响；一次成功不构成可用性保证。

## 真实 Chrome 界面基线

`node scripts/ui-smoke.js` 驱动本机无头 Chrome/Edge（`CHROME_PATH` 可覆盖），经 Chrome DevTools Protocol 点击真实界面并检查 DOM。2026-12-24 基线 15 项通过，验证：

- 带一次性密钥打开控制台后地址栏 fragment 被移除，页面显示待开窗表单；
- 未监听端口显示友好的中文错误，返回表单保留目标；
- 真实演示站点启动 Quick Tunnel，看到启动态、在线地址、可停止状态与日志，公网读取演示标记成功；
- 桌面与 390px 窄屏无水平溢出，保存截图；
- 停止后回到待开窗；刷新保留本机会话；清除 Cookie 后只看到本机门页，看不到控制表单；
- 页面没有未捕获异常。

`ui-smoke.json` 与对应截图是 **2026-12-24 的基线**，早于国内路线加入。`scripts/ui-smoke.js` 后来扩展了 cpolar 表单检查，但 2026-12-29 复跑时 Quick 阶段被 Cloudflare `429` 限流，整轮没有完成，因此没有用该次结果覆盖原基线或截图。国内路线用下面的独立浏览器检查，不依赖 Quick Tunnel 或真实账号。

## cpolar：真实客户端与浏览器

`node scripts/cpolar-ui-smoke.js` 用隔离临时数据目录启动控制台，实际驱动无头 Chrome。2026-12-29 的 **18/18** 项检查覆盖：

- 官网免费注册、登录与 Authtoken 引导链接正确；
- 密码框默认遮罩，只有显式点击才显示，并能重新遮罩；
- 桌面与 390px 窄屏无横向溢出；
- 空 Authtoken 被拦截且不会进入运行页，输入后错误提示清除；
- 通过界面提交**明显合成的无效 Authtoken**，等待真实官方客户端下载、版本确认与认证失败；核对错误界面仅显示排查提示、不回显 token、输入框清空、日志出现 `[已隐藏]`、临时运行配置删除，且 token 未出现在界面、日志或报告中；
- 无未处理界面异常，错误视图窄屏不溢出。

证据：[`cpolar-ui-smoke.json`](verification/cpolar-ui-smoke.json)、[引导表单截图](screenshots/desktop-cpolar.png)、[认证失败截图](screenshots/cpolar-auth-failure.png)。

**边界：** 没有真实 cpolar 账号参与，客户端认证阶段被拒绝，未得到可用公网地址；成功在线、地址解析、免费额度、带宽与公网回程均未验证。不能据此声称有效凭据一定能通过认证。

## NATAPP：真实客户端与浏览器

`node scripts/natapp-ui-smoke.js` 要求本地已有官方客户端，或 `NATAPP_SMOKE_CLIENT` 指向它；脚本不下载、不安装。2026-12-29 使用真实官方 Windows x64 `natapp 3.0.6` 与无头 Chrome，**18/18** 项覆盖：

- 官网注册、登录、「我的隧道」入口及 16 位 Authtoken 引导链接正确；
- 密码框默认遮罩、显式显隐，桌面与 390px 无横向溢出；
- 空值拦截、输入后错误清除；
- 通过界面提交合成的无效 token，真实客户端拒绝后显示可行动的中文错误；错误视图没有公网地址，输入框清空，日志为 `[已隐藏]`，临时运行配置清理，token 不存在于界面、日志与报告；
- 无未处理异常，错误视图无横向溢出。

证据：[`natapp-ui-smoke.json`](verification/natapp-ui-smoke.json)、[引导表单截图](screenshots/desktop-natapp.png)、[认证失败截图](screenshots/natapp-auth-failure.png)。

**边界：** 历史上曾通过官方安装器取得该本地客户端；当前版本已删除自动安装链路，只允许手动安装后探测。测试没有用真实有效账号，也没有验证成功上线、公网入口或回程；免费额度、实名要求和官方客户端后续版本的输出格式可能不同。

## 后台一键脚本实机

Windows x64 真实运行 `start.cmd --no-open`、`restart.cmd --no-open`、`status.cmd`、`stop.cmd`：

- 首次启动打印新的一次性登录地址；重复启动只报告已运行 PID；
- 重启更换 PID、控制台 origin 与一次性地址，旧地址不再有效；
- 停止后后台进程和状态文件消失，隧道收回；
- 后台控制、状态与日志不泄露一次性地址或隧道凭据。

自动测试在隔离目录与 `LOCAL2OPEN_SERVICE_DIR` 下重跑这些行为并检查包装脚本可调用。POSIX `.sh` 在 Windows 无法等价实机验证，只在 Linux/macOS 语法检查与相应测试分支覆盖；未在真实 macOS/Linux 主机执行，WSL 也未作为发布前必测项。

## 如何复现

需要 Node.js ≥22；真实浏览器脚本还需要本机 Chrome/Edge 与网络。不要把真实 Authtoken、Tunnel Token 或一次性地址写入报告。NATAPP 客户端请先按 [PROVIDERS.md](PROVIDERS.md) 手动准备。

```bash
npm test
npm run test:coverage
npm run check
npm run smoke                    # 真实公网，临时 Quick Tunnel，演示页只有演示标记
node scripts/ui-smoke.js         # 真实 Chrome，快速公网往返
node scripts/cpolar-ui-smoke.js  # 真实 cpolar 客户端，合成无效凭据
node scripts/natapp-ui-smoke.js  # 官方 NATAPP 客户端，合成无效凭据，不自动下载
```

仅影响文档的改动不需要重新跑真实公网；发布新版本时应重新运行 `npm test`、`npm run check` 并更新本页数字。真实生命周期脚本不是普通 CI 的必跑项，因为它们依赖公网、浏览器、本机客户端或第三方服务。完整发布步骤见 [RELEASING.md](RELEASING.md)。
