# 开窗 Local2Open

> 给 localhost，开一扇公网窗。

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-83%20passing-2f855a)](docs/VERIFICATION.md)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-256b57)](package.json)
[![License](https://img.shields.io/badge/license-MIT-256b57)](LICENSE)
[![Release](https://img.shields.io/badge/release-v1.1.0-2f855a)](https://github.com/namejlt/local2open/releases/tag/v1.1.0)

**开窗 Local2Open** 是一个中文、开源、零运行时依赖的本地服务公网隧道控制台。运行一条命令，它会启动只监听本机的图形界面，通过 Cloudflare Quick Tunnel、Cloudflare Named Tunnel、Tailscale Funnel，或面向国内网络的 cpolar、NATAPP，把正在开发的服务开放到公网。

不用背 `cloudflared` 参数，不用手工拼重连逻辑，也不用把管理接口暴露出去。填地址、选路线、推开窗；停止时收回入口，本机服务不受影响。

![开窗控制台：一条真实 Quick Tunnel 在线时的界面](docs/screenshots/desktop-online.png)

## 目录

- [它解决什么问题](#它解决什么问题)
- [快速开始](#快速开始)
- [五条路线](#五条路线)
- [国内路线：cpolar 与 NATAPP](#国内路线cpolar-与-natapp)
- [一键启动、重启与停止](#一键启动重启与停止)
- [命令行与环境变量](#命令行与环境变量)
- [安全设计](#安全设计)
- [验证与已知限制](#验证与已知限制)
- [项目结构、参与贡献与许可证](#项目结构参与贡献与许可证)

## 它解决什么问题

- **一条命令就有界面**：`npm start` 启动仅本机可达的控制台，并尝试自动打开浏览器。
- **真的在管理隧道**：检查本地服务、准备官方客户端、从客户端日志确认真实在线，而不只是把进程拉起来。
- **不止一种路线**：临时分享用 Quick Tunnel，固定域名用 Named Tunnel，已有 Tailscale 可以用 Funnel；国内网络可选 cpolar 或 NATAPP。
- **安全默认值**：一次性登录密钥、`HttpOnly` 会话、同源校验、仅回环监听、严格 CSP、日志脱敏，以及拒绝把控制台自身当成隧道目标。
- **失败时讲人话**：端口没开、客户端缺失、连接中断、超时和重连耗尽都有中文说明和下一步建议；凭据不留在浏览器存储里。
- **轻量、可审计**：纯 Node.js ESM，无第三方运行时依赖，也没有前端构建步骤。

更多界面见 [桌面待开窗](docs/screenshots/desktop-idle.png)、[连接失败提示](docs/screenshots/desktop-error.png) 和 [移动端截图](docs/screenshots/mobile-online.png)。这些截图来自真实 Chrome 无头会话，不是设计稿。

## 快速开始

要求 **Node.js 22 或更新版本**。没有运行时依赖，克隆后即可启动：

```bash
git clone https://github.com/namejlt/local2open.git
cd local2open
npm start
```

也可以在仓库目录运行 `npm install -g .` 后使用 `local2open` 命令。当前通过 GitHub 源码发布，**不是 npm 中央仓库的已发布包**；没有安装器、桌面应用或系统服务。

终端会打印一个带 `#t=…` 的一次性地址，并尝试打开默认浏览器。**它相当于本机控制台的临时钥匙，请不要贴到聊天、截图或 issue 里。** 页面读取后立即把密钥从地址栏移除，再把它换成有效期 12 小时的仅本机会话。

想先体验？打开两个终端：

```bash
# 终端一：启动仓内演示站点（http://127.0.0.1:4173）
npm run demo

# 终端二：启动控制台
npm start
```

在「本地服务地址」填 `4173` 或 `http://localhost:4173`，选「快速开窗」，点击「推开这扇窗」。首次使用会从 Cloudflare 官方 GitHub Release 下载 `cloudflared` 到 `~/.local2open/bin/` 并校验版本，以后直接复用。已有服务也可以直接填它的本机端口或 `http://127.0.0.1:<端口>`。

## 五条路线

| 路线 | 公网入口 | 需要准备 | 验证状态 |
| --- | --- | --- | --- |
| **Cloudflare Quick** | 每次随机的 `https://*.trycloudflare.com` | 可访问 Cloudflare 的公网；首次自动下载客户端 | 真实公网往返、界面与停止后失效已验证 |
| **Cloudflare Named** | 你配置的固定主机名 | Cloudflare 账号、域名、Tunnel Token | 参数、脱敏、日志与失败路径有自动测试；未用真实账号验证 |
| **Tailscale Funnel** | 固定的 `https://*.ts.net` | 已安装并登录的 Tailscale，已启用 Funnel/HTTPS | 缺失客户端、命令与在线解析有自动测试；本机无 Tailscale，未做真实 Funnel 验证 |
| **cpolar 极点云** | 国内网络可达的随机公网地址 | 注册并登录 cpolar，复制 Authtoken；客户端可自动准备 | 真实官方客户端与 Chrome 验证了拒绝无效凭据、脱敏和清理；**未验证有效账号上线** |
| **NATAPP** | 国内网络可达的随机域名 | 注册登录 NATAPP、手动安装官方客户端、创建 Web 隧道并复制 Authtoken | 真实官方客户端与 Chrome 验证了拒绝无效凭据、引导、脱敏和清理；**未验证有效账号上线** |

当前管理的是 Cloudflare、Tailscale、cpolar 和 NATAPP；没有 ngrok、frp 或自建反代适配器。每条路线的凭据格式、官方入口、限制与详细步骤见 **[docs/PROVIDERS.md](docs/PROVIDERS.md)**。

Cloudflare Named Tunnel 需要在 Cloudflare 侧把公开主机名映射到对应本地服务；本工具不会替你修改远端路由。Tailscale Funnel 由已登录的 `tailscale` 命令完成转发，本工具不会自动下载或登录 Tailscale。

## 国内路线：cpolar 与 NATAPP

**cpolar** 是国内网络下最省事的一条路线：在控制台选择「国内免费 ✦ 需注册」，按表单打开[免费注册](https://dashboard.cpolar.com/signup)或[登录](https://dashboard.cpolar.com/login)页，在后台「验证」页复制 [Authtoken](https://dashboard.cpolar.com/auth)，回到控制台粘贴后即可开窗。首次使用时本工具会从 cpolar 官网下载并校验官方便携客户端 **v3.3.12**，也可用 `LOCAL2OPEN_CPOLAR` 指向手动安装的客户端。

**NATAPP** 由用户自己准备客户端：按[官网注册](https://natapp.cn/register)或[登录](https://natapp.cn/login)后，在[「我的隧道」](https://natapp.cn/tunnel/lists)创建 Web 隧道，从 [NATAPP 官方下载入口](https://natapp.cn/#download)手动取得客户端，再粘贴该隧道的 16 位 Authtoken。用 `LOCAL2OPEN_NATAPP` 指向 `natapp` / `natapp.exe`，或把它放在工具的探测路径中。**本工具不会下载或执行 NATAPP 安装脚本。**

截至 **2026-12-29**，[cpolar 定价页](https://www.cpolar.com/pricing)展示免费版为“永久免费、1 Mbps、随机 URL”，[NATAPP 官网](https://natapp.cn/#download)展示注册用户免费隧道为“永久免费、1 Mbps、2 GB/月、随机域名/端口不定时更换”。这些是第三方套餐规则，可能变化；本项目不承诺永久免费、固定域名、SLA 或无限流量。本项目不代注册、不代登录、不代实名，也不会绕过官方额度。

> **凭据提醒：** Authtoken 相当于账号钥匙。不要发给别人、贴进截图或写进 issue。cpolar/NATAPP 官方客户端需要临时明文配置文件，本工具只在本次运行期间将其写入数据目录并尽力清理；详见 [SECURITY.md](SECURITY.md)。

## 一键启动、重启与停止

除了前台 `npm start`，仓库根目录提供后台控制脚本（后台进程不等于系统服务）：

| 操作 | Windows | macOS / Linux | npm 脚本 |
| --- | --- | --- | --- |
| 启动 | `start.cmd` | `./start.sh` | `npm run service:start` |
| 重启 | `restart.cmd` | `./restart.sh` | `npm run service:restart` |
| 查看状态 | `status.cmd` | `./status.sh` | `npm run service:status` |
| 停止 | `stop.cmd` | `./stop.sh` | `npm run service:stop` |

- **启动**：在本机后台启动控制台，自动打开默认浏览器，并在终端打印新的一次性登录地址。重复启动是幂等的；并发启动由 `.run/operation.lock` 串行化。
- **重启**：先优雅停止旧进程，再启动新实例。PID、控制台端口和一次性登录地址都会更换，旧地址和旧会话失效。
- **停止**：回报正在取消的客户端准备或下载任务，收回隧道，清理临时凭据并关闭控制台。
- **选项**：脚本可转发普通启动参数，例如 `start.cmd --no-open --port 43127`。

运行状态和日志位于 `.run/`（可用 `LOCAL2OPEN_SERVICE_DIR` 改位置）。`.run/service.json` 含 PID、实例、origin 和随机控制密钥，但**不含一次性登录地址或隧道凭据**；正常停止会删除状态文件。Windows x64 的四个 `.cmd` 已做真实生命周期复验；POSIX 脚本有自动测试覆盖但未在真实 macOS/Linux 主机执行。

## 命令行与环境变量

```text
local2open [选项]

  --port <端口>       控制台只监听 127.0.0.1 的指定端口；默认 0，由系统选择空闲端口
  --no-open          不自动打开浏览器，只打印一次性登录地址
  --data-dir <目录>   客户端下载与运行数据目录；默认 ~/.local2open
  -h, --help          显示帮助
  -v, --version       显示版本
```

| 环境变量 | 用途 |
| --- | --- |
| `LOCAL2OPEN_CLOUDFLARED` | 指定自行信任的 `cloudflared`，跳过自动下载 |
| `LOCAL2OPEN_TAILSCALE` | 指定 `tailscale` 可执行文件 |
| `LOCAL2OPEN_CPOLAR` | 指定手动安装的 cpolar 客户端 |
| `LOCAL2OPEN_NATAPP` | 指定手动安装的 NATAPP 客户端（必需，除非它已在探测路径中） |
| `LOCAL2OPEN_SERVICE_DIR` | 修改后台脚本状态/日志目录，默认仓库内 `.run/` |
| `CHROME_PATH` | 指定真实浏览器验证脚本使用的 Chrome/Edge |

按 `Ctrl+C` 时先停止隧道、收回公网入口并结束客户端进程，再清理 cpolar/NATAPP 的临时配置，最后关闭控制台。

## 安全设计

Local2Open 保护的是**控制面**。它不会替你给被暴露的业务应用增加鉴权，也不会过滤公网请求；不要把没有保护的管理后台、数据库或文件服务开到公网。

| 边界 | 实现 |
| --- | --- |
| 控制台 | 只绑定 `127.0.0.1` / `::1`；每次启动生成 256 位一次性密钥，放 URL fragment，一次交换即作废；会话为 `HttpOnly; SameSite=Strict` |
| 状态变更 | `/api/tunnel/start`、`/api/tunnel/stop` 校验会话、同源 `Origin`、自定义头与 JSON 媒体类型 |
| 浏览器 | 严格 CSP、无外部资源、`frame-ancestors 'none'`、防嗅探和 `no-referrer`；动态文本使用 `textContent` |
| 输入与进程 | 本地目标受限并校验；子进程不经过 shell；拒绝地址内凭据和非法 token；拒绝把控制台自身作为目标 |
| 凭据 | Tunnel Token、Authtoken、一次性登录地址与已知日志字段脱敏；浏览器只记住路线与本地目标，不保存凭据 |
| 下载 | Cloudflare 仅取官方 Release，cpolar 仅取官网固定版本路径；最多两次自动重连，旧回调不能复活已停止隧道 |

cpolar/NATAPP 的临时配置确实会把 Authtoken 明文写入本次数据目录（`0600`，Windows 依赖目录 ACL），并在正常停止、失败或退出后删除。Cloudflare Named Tunnel 的 Token 会出现在官方客户端 argv 中。自动下载使用官方 HTTPS 和版本校验，没有独立签名或固定摘要校验。**完整威胁模型、已知取舍与私密漏洞报告方式见 [SECURITY.md](SECURITY.md)。**

## 验证与已知限制

当前版本 **v1.1.0** 的自动检查和真实环境验证：

| 检查 | 结果 |
| --- | --- |
| `npm test` | **83 项通过，0 失败**（Windows x64，Node.js 26.15.1） |
| `npm run check` | 语法与 CLI 检查通过，覆盖 29 个 JavaScript 文件 |
| 真实 Cloudflare 公网往返 | `cloudflared 2026.12.2`，公网 GET 演示页返回 200；停止后旧地址返回 530 |
| 真实 Chrome 冒烟 | Cloudflare Quick 基线；cpolar 与 NATAPP 各 18/18 项检查通过 |
| 后台脚本 | Windows x64 实机通过 start/status/restart/stop；POSIX 仅自动测试与语法检查 |

测试覆盖隧道状态机、下载与取消、配置注入拒绝、凭据脱敏、日志在线识别、进程清理、控制台安全、后台锁与并发启动等。每个报告的验证日期、命令、证据文件和限制见 **[docs/VERIFICATION.md](docs/VERIFICATION.md)**；原始报告在 [`docs/verification/`](docs/verification/)。

**范围说明：**

- cpolar 与 NATAPP 只实测了真实官方客户端的**认证失败路径**（合成无效凭据），没有真实有效账号，因此未验证成功上线、免费额度或公网回程。
- Cloudflare Named Tunnel、Tailscale Funnel 没有对应真实账号的端到端验证；请先在非敏感服务上确认。
- 真实运行验证只在 Windows x64 完成；Linux/macOS 由单元测试、语法检查和 GitHub Actions 矩阵覆盖。
- 后台脚本是轻量监督进程，不是系统服务：不支持开机自启、崩溃自动拉起、托盘或桌面应用。
- 持久化只保存下载的客户端与界面偏好；不保存隧道凭据。本机同用户/管理员仍可读取明文临时配置或进程参数，见安全文档。

## 项目结构、参与贡献与许可证

```text
bin/local2open.js       可执行入口
src/cli.js              参数、启动、浏览器、信号与退出
src/server.js           仅回环 HTTP 控制台：授权、会话、CSRF、CSP、API
src/tunnel-manager.js   状态机：探测、启动、日志解析、重连、取消、停止
src/cloudflared.js      Cloudflare 客户端下载、安装、版本校验
src/cpolar.js           cpolar 客户端、ZIP 校验、临时 YAML
src/natapp.js           NATAPP 本地客户端探测、临时 INI、日志解析
src/providers.js        五种路线的参数、在线信号与脱敏规则
src/public/             原生 HTML / CSS / ESM 前端，无构建步骤
scripts/service.js      后台启动、重启、停止、状态与一次性地址交付
scripts/                真实公网、真实浏览器验证脚本
start/restart/stop/status.cmd|.sh  一键后台控制入口
test/                   基于 node:test 的自动测试
docs/                   路线说明、验证证据、截图与发布流程
```

开发与验证命令：

```bash
npm test                           # 全部自动测试
npm run test:coverage              # 可选覆盖率观察
npm run check                      # 语法与 CLI 检查
npm run demo                       # 演示站点 http://127.0.0.1:4173
npm run smoke                      # 真实 Cloudflare Quick 往返，需要公网
node scripts/ui-smoke.js           # 真实 Chrome Quick 往返，需要公网
node scripts/cpolar-ui-smoke.js    # 真实 cpolar 客户端，合成无效凭据，需要网络
node scripts/natapp-ui-smoke.js    # 需要 Chrome 与本地官方 NATAPP 客户端
```

- [CONTRIBUTING.md](CONTRIBUTING.md)：开发约定、测试要求、提交与 PR 流程。
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)：贡献者行为准则。
- [SECURITY.md](SECURITY.md)：威胁模型、已知取舍、私密漏洞报告。
- [docs/RELEASING.md](docs/RELEASING.md)：维护者发布清单。
- [CHANGELOG.md](CHANGELOG.md)：版本变更记录；v1.1.0 是当前推荐版本，首个公开版为 v1.0.0。

项目采用 [MIT License](LICENSE)，版权归 namejlt 与 Local2Open contributors 所有（2026）。欢迎 issue、文档修订、测试补充与聚焦的 PR；较大的功能或行为变化请先讨论范围和验证方式。

感谢 Cloudflare 的 [`cloudflared`](https://github.com/cloudflare/cloudflared)、[Tailscale Funnel](https://tailscale.com/kb/1223/funnel)、[cpolar 极点云](https://www.cpolar.com/) 与 [NATAPP](https://natapp.cn/) 提供实际隧道能力。Local2Open 是独立开源项目，与这些服务商没有隶属或背书关系；使用第三方服务受其各自条款约束。
