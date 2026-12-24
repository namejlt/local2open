# 开窗 Local2Open

> 给 localhost，开一扇公网窗。

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-55%20passing-2f855a)](#验证)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-256b57)](#技术结构)
[![License](https://img.shields.io/badge/license-MIT-256b57)](LICENSE)

**开窗 Local2Open** 是一个中文、开源、零运行时依赖的本地服务公网隧道控制台。运行一条命令，它会启动只监听本机的图形界面，帮你通过 Cloudflare Quick Tunnel、Cloudflare 固定隧道或 Tailscale Funnel 把正在开发的服务开放到公网。

不用背 `cloudflared` 参数，不用手工拼重连逻辑，也不用把管理接口暴露出去。填地址、选路线、推开窗；关闭时收回入口，本机服务不受影响。

![开窗控制台：一条真实 Quick Tunnel 在线时的界面](docs/screenshots/desktop-online.png)

## 为什么是「开窗」

- **一条命令就有界面**：`npm start` 启动仅本机可达的控制台，并自动打开浏览器。
- **真的在管理隧道**：检查本地服务、准备官方客户端、从客户端日志确认真实在线，而不只是把进程拉起来。
- **不止一种路线**：临时分享用 Quick Tunnel，固定域名用 Named Tunnel，已有 Tailscale 可以用 Funnel。
- **安全默认值**：一次性登录密钥、`HttpOnly` 会话、同源校验、仅回环监听、严格 CSP、日志脱敏，以及拒绝把控制台自身当成隧道目标。
- **失败时讲人话**：端口没开、客户端缺失、连接中断、超时和重连耗尽都有中文说明与下一步建议；真实日志留在界面里，凭据不留在浏览器里。
- **轻量、可审计**：纯 Node.js ESM，无运行时 npm 依赖；核心逻辑与浏览器代码都在这个仓库里。

## 界面

| 待开窗 | 无法连接本地服务 |
| --- | --- |
| ![桌面端待开窗页面](docs/screenshots/desktop-idle.png) | ![端口未监听时的中文错误说明](docs/screenshots/desktop-error.png) |

在线后的页面会给出可复制的 HTTPS 地址、连接状态、停止按钮和实时日志。所有截图都来自本仓库的真实 Chrome 无头会话，而不是设计稿。

## 快速开始

要求 **Node.js 22 或更新版本**（开发与验证使用 Node.js 26.15.1）。没有运行时依赖，因此克隆后可直接启动：

```bash
git clone https://github.com/namejlt/local2open.git
cd local2open
npm start
```

Windows、macOS、Linux 使用相同命令。也可以全局安装后运行：

```bash
npm install -g .
local2open
```

终端会打印一个带 `#t=…` 的一次性地址，并尝试用默认浏览器打开。**这个地址相当于本机控制台的临时钥匙，请不要贴到聊天、截图或 issue 里。** 页面读完地址后会立刻把它从地址栏移除，再用它交换有效期 12 小时的仅本机会话。

想先看看？打开两个终端：

```bash
# 终端一：启动仓内演示站点
npm run demo

# 终端二：打开控制台
npm start
```

在「本地服务地址」填 `4173` 或 `http://localhost:4173`，选「快速开窗」，然后点击「推开这扇窗」。首次使用会从 Cloudflare 官方 GitHub Release 下载 `cloudflared` 到 `~/.local2open/bin/` 并校验版本；以后直接复用。

## 命令行

```text
local2open [选项]

  --port <端口>       控制台端口，默认 0（系统选择空闲端口）
  --no-open          不自动打开浏览器，仅打印一次性地址
  --data-dir <目录>   客户端与数据目录，默认 ~/.local2open
  -h, --help          查看帮助
  -v, --version       查看版本
```

环境变量 `LOCAL2OPEN_CLOUDFLARED=/path/to/cloudflared` 可以指定自己信任的客户端，跳过自动下载。Tailscale 客户端会自动探测；也可用 `LOCAL2OPEN_TAILSCALE` 指定路径。按 `Ctrl+C` 时先停止隧道、收回公网入口并结束客户端进程，再关闭控制台。

## 三条路线

| 路线 | 适合 | 公网地址 | 你需要准备 | 本次 1.0.0 验证范围 |
| --- | --- | --- | --- | --- |
| **Cloudflare 快速隧道** Quick | 演示、联调、临时分享 | 每次随机的 `https://*.trycloudflare.com` | 可访问的公网，首次需下载官方客户端 | **真实公网往返、界面、停止后失效均已验证** |
| **Cloudflare 固定隧道** Named | 长期使用自己的域名 | 你配置的固定主机名 | Cloudflare 账号、域名、已配置的 Tunnel Token | 参数构造、密钥不泄露、日志确认与失败路径有自动测试；未用真实账号验证 |
| **Tailscale Funnel** | 已有 Tailscale 的私人网络 | 固定的 `https://*.ts.net` | 已登录的 Tailscale、已启用 Funnel 与 HTTPS | 缺失客户端、命令与在线解析有自动测试；本机没有 Tailscale，未做真实 Funnel 验证 |

### Cloudflare 快速隧道

填本机地址后即可开窗，不需要 Cloudflare 账号。Cloudflare 的免账号快速隧道定位是试验和临时使用，**不提供可用性保证**，地址会在重新开后变化。停止后旧地址会失效。

「只让指定邮箱的访客进入」会把邮箱或 `*@example.com` 形式的域通配符传给 `cloudflared` 的 `--allowed-mail`，用于 Cloudflare 提供的受保护 Quick Tunnel。它不能代替你自己应用内的鉴权；对敏感服务请同时做好应用鉴权、限流和数据保护。

### Cloudflare 固定隧道

先在 Cloudflare 创建并配置一个 remotely-managed Named Tunnel，把公开主机名映射到你的本地服务，然后在本控制台填入：

1. 本地服务地址：用于开窗前连通性检查和界面展示；
2. Tunnel Token：由 Cloudflare 签发的运行凭据；
3. 公开主机名：例如 `https://app.example.com`。

**重要：** 固定隧道由 `cloudflared tunnel run --token` 按 Cloudflare 侧的 ingress 配置转发。请确保 Cloudflare 中该主机名的服务地址与控制台里填的本地地址一致；控制台不能替你校验或修改远端路由。Tunnel Token 仅保存在管理器内存里并交给子进程，不写入状态、日志、`localStorage` 或终端输出；但它在子进程参数中，本机同用户的其他进程可能看到命令行参数，这是官方运行方式的固有限制。

### Tailscale Funnel

本工具**不会自动下载或登录 Tailscale**。请先自行安装、`tailscale up`，并在 tailnet 管理台启用 Funnel 与 HTTPS。控制台探测到 `tailscale` 后执行前景的 `tailscale funnel <本机地址>`，由 Funnel 输出确认固定 `*.ts.net` 地址。首次启用可能需要按 Tailscale 提示在浏览器确认；公网端口受 Tailscale 规则限制（443、8443、10000）。

## 安全边界

Local2Open 保护的是**控制面**，不会替你给被暴露的业务应用增加登录，也不会过滤公网请求。把没有鉴权的管理后台、数据库或文件服务开到公网，仍然是危险的。

| 面 | 做法 |
| --- | --- |
| 控制台网络 | 只绑定 `127.0.0.1` 或 `::1`，默认随机空闲端口；不能配置为 `0.0.0.0`。 |
| 首次授权 | 每次启动生成 256 位随机一次性密钥，放在 URL fragment，不随 HTTP 发出；成功交换一次即作废，连续失败会临时锁定。 |
| 会话 | `local2open_session` 为 `HttpOnly; SameSite=Strict; Path=/`，服务端记录过期时间并惰性清理；不提供关闭浏览器后的持久登录。 |
| 状态变更 | `/api/tunnel/start` 与 `/api/tunnel/stop` 要求有效会话、同源 `Origin`、自定义 `X-Local2Open: 1` 和 JSON 媒体类型；跨站表单/脚本不能直接操作。 |
| 浏览器隔离 | 严格 CSP（无内联脚本、无外部资源）、`frame-ancestors 'none'`、`X-Content-Type-Options`、`Referrer-Policy: no-referrer`、COOP/CORP、`no-store`；动态文本用 `textContent`。 |
| 输入边界 | 目标仅允许 `localhost`、`127.0.0.1`、`[::1]`，支持 `http/https` 与裸端口，不接受地址内凭据、路径或查询；禁止指向控制台自己。Token 与主机名经过格式校验。 |
| 进程边界 | 子进程不经过 shell，参数作为独立元素传递；停止时结束客户端进程树，旧回调不能复活隧道；自动重连最多两次。 |
| 日志 | 去除 ANSI/控制字符；已知 Tunnel Token、`--token`、查询参数和字段形式的 token 会替换为 `[已隐藏]`；浏览器日志上限 500 行、状态日志上限 200 行。 |
| 下载 | 只从 Cloudflare 官方 `github.com/cloudflare/cloudflared` Release 取客户端，先写临时文件，`--version` 校验通过后再原子改名；Windows 上对短暂的杀毒扫描占用做有限重试。 |

仍需知道的限制：

- 当前下载走 **HTTPS 官方 Release + 版本校验**，没有内建签名或固定摘要校验；高保证环境请使用 `LOCAL2OPEN_CLOUDFLARED` 指向自行校验过的客户端。
- 这是本机单用户工具，不防御已经拿到你 Windows/macOS/Linux 用户权限的恶意进程、被攻陷的浏览器、代理或上游隧道服务。
- 控制面不开在公网，也不支持多用户、远程团队管理或 RBAC。若在远程主机上使用，请通过 SSH 端口转发等可信通道访问其回环端口，不要自行把控制台反代到公网。
- 第三方提供商的可用性、域名信誉、流量策略和隐私条款由它们决定。遇到 Cloudflare 浏览器警告时，先确认这是你的隧道地址，且业务内容适合公开展示。

完整威胁模型与漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 验证

所有证据在 [`docs/verification/`](docs/verification/)，截图在 [`docs/screenshots/`](docs/screenshots/)。验证时间为 **2026-12-24**，环境为 Windows x64、Node.js 26.15.1、真实 Chrome；公网地址是临时 Quick Tunnel，验证后已经主动收回。

### 自动化测试

```text
npm test        # 55 项通过，0 失败
npm run check   # CLI、服务端、隧道管理、浏览器脚本语法检查通过
```

测试覆盖：二进制定位与下载安装、输入校验、官方参数构造、日志脱敏与在线信号、进程失败/超时/重连/停止竞态、控制台 CSP 与会话、CSRF/同源/请求限制、CLI 参数与优雅退出，以及一个真实子进程的“打印一次性地址 → 换取会话 → 读取状态”启动路径。

### 真实公网往返

```bash
npm run smoke
```

[`live-smoke.json`](docs/verification/live-smoke.json) 记录了一次完整的真实执行：

- 状态从 `idle → starting → online`；
- 经控制台 API 启动 Cloudflare Quick Tunnel，取得真实 `https://*.trycloudflare.com` 地址；
- 从公网 `GET` 到演示站点，HTTP **200**，收到只有本项目演示页包含的标记；
- 通过控制台停止后回到 `idle`；
- 再访问旧公网地址返回 **530**，不再包含演示标记，证明入口确实被收回。

该次运行的客户端为标准 `cloudflared 2026.12.2`。验证日志与报告只包含临时地址和本机临时端口，不包含 Tunnel Token 或登录密钥。

### 真实浏览器界面

```bash
node scripts/ui-smoke.js
```

脚本驱动无头 Chrome，通过 Chrome DevTools Protocol 实际点击界面并检查 DOM；要求本机有 Chrome 或 Edge（可用 `CHROME_PATH` 指定）。它验证：

- 带一次性密钥打开控制台后地址栏 fragment 被移除，页面显示待开窗表单；
- 填写未监听端口会显示友好的中文错误页，返回表单时保留目标；
- 填写真实演示站点并启动 Quick Tunnel，看到启动态、在线地址、可停止状态与日志；
- 在同一会话中从公网读取演示标记成功；
- 检查桌面与 390px 窄屏没有水平溢出，并保存截图；
- 停止后回到待开窗；刷新仍保留本机会话；清除 Cookie 后只看到本机门页，看不到控制表单；
- 页面没有未捕获异常。

最终机器可读结果见 [`ui-smoke.json`](docs/verification/ui-smoke.json)。自动化单元测试中的 Named/Tailscale 使用注入的进程替身，不代表已对真实第三方账号做过端到端验证。

## 技术结构

```text
bin/local2open.js       可执行入口
src/cli.js              参数、启动、默认浏览器、信号与退出
src/server.js           仅回环 HTTP 控制台：授权、会话、CSRF、CSP、API
src/tunnel-manager.js   隧道状态机：探测、启动、日志解析、重连、取消、停止
src/cloudflared.js      官方客户端下载、版本校验、安装、重试
src/binaries.js         客户端路径发现
src/providers.js        三种路线参数、在线信号、日志脱敏
src/validation.js       目标、邮箱、Tunnel Token、公开主机名校验
src/network.js          回环目标连通性探测
src/public/             无框架前端（HTML / CSS / 原生 ESM），无构建步骤
examples/demo-site/     用于验证的本地演示站点
scripts/                真实公网与真实浏览器端到端验证
test/                   node:test 自动测试
```

- 运行时：Node.js ≥22 内置模块；**0 个第三方运行时依赖**。
- 前端：原生 HTML、CSS、JavaScript，无 CDN、无遥测脚本。
- 持久化：只把下载的客户端放在数据目录；界面可在 `localStorage` 记住上次的路线与本地目标，不保存 Tunnel Token 或会话。
- 单一活动隧道：管理器一次只允许一条，停止或出错后才能开始下一条。

## 开发

```bash
npm test
npm run test:coverage
npm run check
npm run demo
npm run smoke              # 需要公网；真实 Quick Tunnel
node scripts/ui-smoke.js   # 需要 Chrome/Edge 和公网；真实公网往返
```

欢迎贡献，先读 [CONTRIBUTING.md](CONTRIBUTING.md)。行为变更请同时更新测试、[CHANGELOG.md](CHANGELOG.md) 与相关文档；安全修复请不要先公开细节，按 [SECURITY.md](SECURITY.md) 私下报告。

## 已知限制与后续方向

- 这是一个本机前台控制台，不是系统服务：退出终端后隧道会收回；没有开机自启、守护进程或托盘。
- 当前只管理 Cloudflare 与 Tailscale；没有 ngrok、frp、自建反代等适配器。
- 不支持为 Named 或 Tailscale 自动配置上游资源，需要用户先在自己的账号里完成设置。
- 本次只在 Windows x64 上做了真实公网与浏览器端到端验证；Linux/macOS 有单元测试和平台分支，但未做等价的真实运行验证。GitHub Actions 会在 Linux 与 Windows 上持续跑自动测试。
- 未发布 npm 包或安装器；当前从源码或 `npm install -g .` 使用。

## 许可证与致谢

[MIT](LICENSE) © 2026 贾龙天（namejlt）。

感谢 Cloudflare 的 [`cloudflared`](https://github.com/cloudflare/cloudflared) 与 [Tailscale Funnel](https://tailscale.com/kb/1223/funnel) 提供实际隧道能力。Local2Open 是独立开源项目，与 Cloudflare、Tailscale 没有隶属或背书关系；使用第三方便受其各自条款约束。
