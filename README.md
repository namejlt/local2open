# 开窗 Local2Open

> 给 localhost，开一扇公网窗。

[![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Tests](https://img.shields.io/badge/tests-82%20passing-2f855a)](#验证)
[![Runtime dependencies](https://img.shields.io/badge/runtime%20dependencies-0-256b57)](#技术结构)
[![License](https://img.shields.io/badge/license-MIT-256b57)](LICENSE)

**开窗 Local2Open** 是一个中文、开源、零运行时依赖的本地服务公网隧道控制台。运行一条命令，它会启动只监听本机的图形界面，帮你通过 Cloudflare Quick Tunnel、Cloudflare 固定隧道、Tailscale Funnel，或面向国内网络的 cpolar 极点云免费版、NATAPP，把正在开发的服务开放到公网。

不用背 `cloudflared` 参数，不用手工拼重连逻辑，也不用把管理接口暴露出去。填地址、选路线、推开窗；关闭时收回入口，本机服务不受影响。

![开窗控制台：一条真实 Quick Tunnel 在线时的界面](docs/screenshots/desktop-online.png)

## 为什么是「开窗」

- **一条命令就有界面**：`npm start` 启动仅本机可达的控制台，并自动打开浏览器。
- **真的在管理隧道**：检查本地服务、准备官方客户端、从客户端日志确认真实在线，而不只是把进程拉起来。
- **不止一种路线**：临时分享用 Quick Tunnel，固定域名用 Named Tunnel，已有 Tailscale 可以用 Funnel；国内网络可选 cpolar 极点云免费版或 NATAPP，界面会一步步引导注册、登录、创建隧道并复制 Authtoken。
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

如果当前网络访问 Cloudflare 不方便，可以改选「国内免费」（cpolar 极点云）：先按表单里的三步说明注册并登录免费的 cpolar 账号、复制 Authtoken，再粘贴回表单开窗。它不需要你先在命令行配置客户端。

### 一键启动、重启与停止

除了前台运行 `npm start`，仓库根目录还提供双击或终端直接调用的脚本：Windows 用 [`start.cmd`](start.cmd)、[`restart.cmd`](restart.cmd)、[`stop.cmd`](stop.cmd)、[`status.cmd`](status.cmd)，macOS/Linux 用同名的 `.sh` 脚本。也可以运行 `npm run service:start`、`service:restart`、`service:stop`、`service:status`。

- **启动**：`start.cmd` / `./start.sh` 在本机后台启动控制台（后台进程不等于系统服务），自动打开默认浏览器，并在当前终端打印新的一次性登录地址。已经在健康运行时不会重复启动，只显示 PID 与控制台 origin；若需要新的登录地址，请用重启。同时发起的启动由 `.run/operation.lock` 串行化，只有一个会拉起监督进程；若记录的 PID 仍存在但控制接口暂时无响应，`start` 会拒绝重复启动，`status` 返回非零并保留状态，待其恢复或稍后重试；只有确认 PID 已退出才清理陈旧状态。
- **重启**：`restart.cmd` / `./restart.sh` 先通过本机随机控制密钥请求旧进程优雅停止，确认它退出后再启动新进程，并打印、打开新的一次性地址。旧监听端口、旧登录地址和旧会话不会带到新进程。
- **停止与查看**：`stop.cmd` / `./stop.sh` 收回隧道、清理临时凭据并关闭控制台；`status.cmd` / `./status.sh` 是只读检查，显示 PID、控制台 origin、启动时间和日志位置。脚本可转发普通启动选项，例如 `start.cmd --port 43127 --no-open`。`stop` 和 `restart` 会等待正在取消的客户端下载或解压清理完成，不把仍在准备中的任务留在后台。

后台服务把控制状态和日志写到仓库的 `.run/`（可通过 `LOCAL2OPEN_SERVICE_DIR` 改位置供测试或隔离部署）；`.run/service.json` 只含 PID、实例标识、origin、端口、启动时间、日志路径和本机控制所需的随机控制密钥，不含一次性登录地址或隧道凭据。监督进程会拦截一次性登录地址，不把它写入日志。该地址只交给启动终端和浏览器。类 Unix 上状态与日志文件以 `0600` 创建；Windows 依赖目录 ACL。正常停止会删除状态文件。后台启动/重启/停止脚本已在 Windows x64 上实际验证；POSIX 脚本使用相同 Node 控制器并有自动测试覆盖，但未在真实 macOS/Linux 主机执行。原有 `npm start` 的前台交互不受影响。

## 命令行

```text
local2open [选项]

  --port <端口>       控制台端口，默认 0（系统选择空闲端口）
  --no-open          不自动打开浏览器，仅打印一次性地址
  --data-dir <目录>   客户端与数据目录，默认 ~/.local2open
  -h, --help          查看帮助
  -v, --version       查看版本
```

环境变量 `LOCAL2OPEN_CLOUDFLARED=/path/to/cloudflared` 可以指定自己信任的 Cloudflare 客户端，跳过自动下载。Tailscale 客户端会自动探测；也可用 `LOCAL2OPEN_TAILSCALE` 指定路径。cpolar 可自动准备，也可以用 `LOCAL2OPEN_CPOLAR` 指向手动安装的客户端。NATAPP 客户端必须由你从官网手动安装；用 `LOCAL2OPEN_NATAPP` 指向它，或放在工具的探测路径中。本工具不会为 NATAPP 下载或执行安装脚本。按 `Ctrl+C` 时先停止隧道、收回公网入口并结束客户端进程，再清理 cpolar/NATAPP 的临时配置，最后关闭控制台。

## 五条路线

| 路线 | 适合 | 公网地址 | 你需要准备 | 当前验证范围 |
| --- | --- | --- | --- | --- |
| **Cloudflare 快速隧道** Quick | 演示、联调、临时分享 | 每次随机的 `https://*.trycloudflare.com` | 可访问的公网，首次需下载官方客户端 | **真实公网往返、界面、停止后失效均已验证** |
| **Cloudflare 固定隧道** Named | 长期使用自己的域名 | 你配置的固定主机名 | Cloudflare 账号、域名、已配置的 Tunnel Token | 参数构造、密钥不泄露、日志确认与失败路径有自动测试；未用真实账号验证 |
| **Tailscale Funnel** | 已有 Tailscale 的私人网络 | 固定的 `https://*.ts.net` | 已登录的 Tailscale、已启用 Funnel 与 HTTPS | 缺失客户端、命令与在线解析有自动测试；本机没有 Tailscale，未做真实 Funnel 验证 |
| **cpolar 极点云** 国内免费版 | 国内网络、临时演示与联调 | 官方分配的随机公网地址，重开后可能变化 | 免费注册并登录 cpolar，粘贴后台 Authtoken | 真实官方 `cpolar 3.3.12` 客户端已用无效测试凭据验证配置读取、发起认证、错误提示、脱敏与清理；**没有真实账号，尚未验证在线隧道与公网回程** |
| **NATAPP** 国内免费试用 | 国内网络、临时演示与联调 | 官方为隧道分配的随机域名，可能变化 | 注册登录、手动下载官方客户端，按官网要求实名或选择可用套餐，创建 Web 隧道并复制 Authtoken | 真实官方 `natapp 3.0.6` 客户端、真实 Chrome 已用合成无效凭据验证认证拒绝、引导、脱敏与清理；**没有真实账号，尚未验证在线隧道与公网回程** |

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

### cpolar 极点云（国内网络免费版）

这是给国内网络准备的一条可选路线。cpolar 的免费套餐需要注册账号，提供官方分配的随机公网地址；它不承诺永久固定域名、SLA 或无限流量，具体额度、带宽、连接数和地址保留规则以 [cpolar 官网](https://www.cpolar.com/) 的当前说明为准。本工具不代注册、不代登录，也不绕过套餐限制。

1. 在表单选择「国内免费 ✦ 需注册」，打开官方后台的[免费注册](https://dashboard.cpolar.com/signup)页面创建账号；已有账号直接[登录](https://dashboard.cpolar.com/login)。
2. 登录后进入后台左侧的「验证」页，复制[你的 Authtoken](https://dashboard.cpolar.com/auth)。它相当于账号钥匙，不要发给别人、贴进截图或提交到 issue。
3. 回到控制台，填好本地服务地址，把 Authtoken 粘贴到密码框，点「推开这扇窗」。官方客户端认证成功后，在线页面会显示本次分配的公网地址、日志与「收回这扇窗」按钮。

首次使用会自动从 `https://www.cpolar.com/static/downloads/releases/3.3.12/` 下载对应平台的官方便携 ZIP 到 `~/.local2open/bin/`，只取出其中的客户端，校验 ZIP 条目 CRC 和压缩包大小，并执行 `cpolar version` 确认可用；以后复用。当前固定并实测的是 **v3.3.12**，自动下载覆盖 Windows x64/x86、macOS x64/arm64、Linux x64/x86/arm64/arm；其他平台会明确提示不受支持，请手动安装后设置 `LOCAL2OPEN_CPOLAR`。这一自动下载路径没有内建签名或独立固定 SHA-256 校验。

cpolar 官方客户端不接受命令行里的 Authtoken，因此本工具会在每次启动时生成只属于该次尝试的临时 YAML：`authtoken` 以明文写入数据目录的 `runtime/`，创建模式为 `0600`（类 Unix 上限制其他用户读取；Windows 不把该模式映射为 ACL，依赖数据目录继承的用户权限）；同时设置 `region: cn`、`log: stdout`、`console_ui: false`、`web_addr: 127.0.0.1:0` 与 `inspect: false`。启动路径直接把本地目标写入配置，不经过 shell，也尽量避开常见的 4040 管理端口。正常停窗、出错、客户端退出或控制台退出时会删除该文件；若进程被强杀、断电或系统崩溃，文件可能遗留，请勿分享数据目录。不要把这个临时 YAML、Authtoken 或开启调试的输出发给他人。

**验证范围要说清楚：** 自动测试覆盖了配置生成与注入拒绝、下载校验与失败清理、Argv 不含 Authtoken、认证失败时的中文提示、日志脱敏与重连清理。真实官方客户端曾读取本工具生成的配置并发起认证，但因没有真实账号，使用的是故意无效的测试凭据，服务器在认证阶段拒绝，隧道没有上线。因此本版本**没有做 cpolar 的真实账号公网往返验证**；实际成功日志的在线地址识别也还需要一次真实账号冒烟来最终确认。若你使用时长期停在启动中或显示失败，请先查看下方脱敏后的客户端日志，并保留错误提示反馈问题。

### NATAPP（国内网络，注册后可试用免费 Web 隧道）

NATAPP 是另一条面向国内网络的路线。据 [NATAPP 官网](https://natapp.cn/) 与[新手教程](https://natapp.cn/article/natapp_newbie)在 2026-12-29 的展示，它有面向注册用户的免费 Web 隧道试用，但当前免费时长、是否要求实名、流量与带宽额度、随机域名更换规则、后续收费都以官网和登录后的控制台为准；**它不应被当作永久免费或固定域名的承诺**。本工具不代注册、不代登录、不代实名，也不绕过官方限制。

1. 打开 NATAPP 官网[注册账号](https://natapp.cn/register)，已有账号直接[登录](https://natapp.cn/login)。如页面要求手机号、实名或选择套餐，请按官方当前提示操作。
2. 登录后进入[「我的隧道」](https://natapp.cn/tunnel/lists)，创建或打开一条 **Web** 隧道。把隧道的**本地端口**改成你实际服务的端口，使其与控制台里填写的本地服务地址一致。
3. 复制该隧道对应的 16 位字母数字 **Authtoken**。它不是 NATAPP 网页账号密码；不要截图、发给别人或提交到 issue。
4. 在控制台选择「NATAPP」，填本地服务地址，粘贴 Authtoken 并点「推开这扇窗」。认证成功并分配到公网入口后，运行页会显示官方地址、日志与「收回这扇窗」。

**客户端必须手动准备：** 本工具不会索取或代填你的 NATAPP 网页账号密码，也不会把你的 Authtoken 发给安装端点或执行任何远程安装脚本。请先按上面的引导注册并登录，在 [NATAPP 官网下载入口](https://natapp.cn/#download) 手动下载对应平台的官方客户端，解压到一个受信任的位置。Windows x64 本次实测的官方客户端自报版本为 **3.0.6**，文件名为 `natapp.exe`。本工具只探测已存在的本地可执行文件：优先使用 `LOCAL2OPEN_NATAPP`，也可直接调用 `natapp`（在 `PATH` 中），或放在数据目录的 `bin/`、`~/natapp/` 等常见位置。例如在 PowerShell 中设置 `$env:LOCAL2OPEN_NATAPP = 'C:\tools\natapp\natapp.exe'` 后再启动控制台；在命令提示符中可用 `set LOCAL2OPEN_NATAPP=C:\tools\natapp\natapp.exe`。找不到客户端时界面会提示手动下载并保留已填写的设置，不会自动联网取得脚本、安装器或客户端，也不会以测试目的运行任意下载文件。

运行时，本工具通过 `-config <临时文件>` 传入一个仅本次尝试使用的 `config.ini`：`authtoken` 以明文写入数据目录 `runtime/`，模式 `0600`（Windows 依赖目录 ACL），同时设置日志到 stdout 与 `INFO` 级别，避免默认的本地管理界面。Authtoken 不进入客户端 argv、环境变量、控制台状态、浏览器存储或本工具发出的任何 URL。停止、认证失败、客户端退出或控制台退出后会清理临时配置；若进程被强杀或断电仍可能遗留，请勿分享数据目录。官方客户端的若干日志会回显 `token=…`，本工具会整体替换为 `[已隐藏]`。

**验证范围：** 我们用此前从官方取得的真实 `natapp 3.0.6` 与真实 Chrome 验证了注册/登录/隧道列表链接、密码框遮罩与显式切换、空值拦截、合成无效 Authtoken 被真实客户端拒绝后的中文提示、界面不回显 token、日志 `[已隐藏]`、临时配置清理，以及桌面和 390px 窄屏布局。当前版本另用测试锁定“只探测本地客户端、不请求或执行安装脚本”的边界。NATAPP 的在线日志解析与断线策略依据官方日志模板实现并有自动测试，但**没有真实有效账号，尚未验证客户端真正分配公网地址、成功上线或公网回程**；免费试用到期、实名不足等真实账号错误也需你使用自己的有效凭据确认。若客户端行为与上述版本不同，请保留脱敏后的错误提示反馈。

## 安全边界

Local2Open 保护的是**控制面**，不会替你给被暴露的业务应用增加登录，也不会过滤公网请求。把没有鉴权的管理后台、数据库或文件服务开到公网，仍然是危险的。

| 面 | 做法 |
| --- | --- |
| 控制台网络 | 只绑定 `127.0.0.1` 或 `::1`，默认随机空闲端口；不能配置为 `0.0.0.0`。 |
| 首次授权 | 每次启动生成 256 位随机一次性密钥，放在 URL fragment，不随 HTTP 发出；成功交换一次即作废，连续失败会临时锁定。 |
| 会话 | `local2open_session` 为 `HttpOnly; SameSite=Strict; Path=/`，服务端记录过期时间并惰性清理；不提供关闭浏览器后的持久登录。 |
| 状态变更 | `/api/tunnel/start` 与 `/api/tunnel/stop` 要求有效会话、同源 `Origin`、自定义 `X-Local2Open: 1` 和 JSON 媒体类型；跨站表单/脚本不能直接操作。 |
| 浏览器隔离 | 严格 CSP（无内联脚本、无外部资源）、`frame-ancestors 'none'`、`X-Content-Type-Options`、`Referrer-Policy: no-referrer`、COOP/CORP、`no-store`；动态文本用 `textContent`。 |
| 输入边界 | 目标仅允许 `localhost`、`127.0.0.1`、`[::1]`，支持 `http/https` 与裸端口，不接受地址内凭据、路径或查询；禁止指向控制台自己。Token、Authtoken 与主机名经过格式校验，错误不回显密钥。 |
| 进程边界 | 子进程不经过 shell，参数作为独立元素传递；Cloudflare Token 仅在子进程 argv 中。cpolar Authtoken 只在本次运行的临时 YAML 中，NATAPP Authtoken 只在本次运行的临时 `config.ini` 中，都不进入客户端 argv 或环境变量；配置文件以 `0600` 模式创建（类 Unix 限制其他用户读取，Windows 依赖数据目录 ACL），YAML 标量经过 JSON 引号编码与校验，INI 只写入固定键与校验后的 token，不能注入额外配置。停止时结束客户端进程树并清理配置，旧回调不能复活隧道；自动重连最多两次。 |
| 日志 | 去除 ANSI/控制字符；已知 Tunnel Token、Authtoken、`--token`、查询参数和字段形式的 token 会替换为 `[已隐藏]`（包括 cpolar 失败日志与 NATAPP 状态日志回显的 Authtoken）；浏览器日志上限 500 行、状态日志上限 200 行。后台监督进程另外拦截含一次性登录地址的整行输出。 |
| 下载 | Cloudflare 客户端只从 `github.com/cloudflare/cloudflared` 官方 Release 取；cpolar 只从 cpolar.com 的固定官方版本路径取。先写临时文件，校验所用客户端版本后再原子改名；Windows 上对短暂的杀毒扫描占用做有限重试。cpolar 的 ZIP 只读取并校验目标可执行条目，不按条目路径释放其他文件。NATAPP 不自动下载任何脚本或二进制，只探测你手动安装的本地客户端。 |

仍需知道的限制：

- Cloudflare 与 cpolar 的自动下载走 **官方 HTTPS + 版本校验**，没有独立下载的签名或固定摘要校验；高保证环境请分别使用 `LOCAL2OPEN_CLOUDFLARED`、`LOCAL2OPEN_CPOLAR` 指向自行校验过的客户端。
- **NATAPP 客户端由你本地安装：** 本工具不会下载或执行 NATAPP 的远程安装脚本，也不会校验该脚本的内容、签名或版本；它只信任并使用你手动安装的本地 `natapp` / `natapp.exe`（`LOCAL2OPEN_NATAPP` 可覆盖路径）。该客户端像其他本机程序一样需要你自行判断来源与完整性，本工具不内建对它的签名校验。
- cpolar 的临时 YAML 与 NATAPP 的临时 `config.ini` 都以明文存放本次尝试的 Authtoken。它们不进入控制台状态、浏览器存储或未脱敏日志，但本机同用户或管理员仍可能读到文件；请保护数据目录并确认临时文件已清理。Cloudflare Named Tunnel 的 Token 会出现在子进程 argv 中，NATAPP 客户端也可能把 token 回显到自己的日志里（本工具识别后脱敏），请自行评估本机与网络环境。
- 这是本机单用户工具，不防御已经拿到你 Windows/macOS/Linux 用户权限的恶意进程、被攻陷的浏览器、代理或上游隧道服务。
- 控制面不开在公网，也不支持多用户、远程团队管理或 RBAC。若在远程主机上使用，请通过 SSH 端口转发等可信通道访问其回环端口，不要自行把控制台反代到公网。
- 第三方提供商的可用性、域名信誉、流量策略和隐私条款由它们决定，包括 cpolar 免费套餐的额度、限速与地址变化，以及 NATAPP 免费试用的时长、实名要求、流量与随机域名规则。遇到 Cloudflare 浏览器警告时，先确认这是你的隧道地址，且业务内容适合公开展示。

完整威胁模型与漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 验证

所有证据在 [`docs/verification/`](docs/verification/)，截图在 [`docs/screenshots/`](docs/screenshots/)。Cloudflare 与 Tailscale 的基线验证时间为 **2026-12-24**；cpolar、NATAPP 与后台脚本在 **2026-12-29** 补充验证。环境为 Windows x64、Node.js 26.15.1、真实 Chrome；公网地址是临时 Quick Tunnel，验证后已经主动收回。

### 自动化测试

```text
npm test        # 83 项通过，0 失败
npm run check   # CLI、服务端、隧道管理、浏览器脚本语法检查通过
```

测试覆盖：二进制定位与下载安装、输入校验、官方参数构造、日志脱敏与在线信号、进程失败/超时/重连/停止竞态、下载取消后的子进程终止与临时文件清理、控制台 CSP 与会话、CSRF/同源/请求限制、CLI 参数与优雅退出，以及一个真实子进程的“打印一次性地址 → 换取会话 → 读取状态”启动路径。cpolar 另有异步 ZIP 安全提取、CRC/版本校验、YAML 注入拒绝、Authtoken 不出现在 argv/状态/日志、认证失败与重连后临时配置删除的测试。NATAPP 另有 token 格式、固定配置键与注入拒绝、只探测本地客户端而不发起下载或执行脚本、状态/错误日志脱敏、在线信号与清理的测试。后台脚本另有幂等启动、并发启动串行化、存活但暂不响应的进程不被误清理、一次性地址单次兑换与旧地址失效、重启更换实例/控制台 origin、停止清理和包装脚本的测试。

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

cpolar 的验证则不冒充实网成功：2026-12-29 实际下载并运行了官方 Windows x64 `cpolar version 3.3.12`，用临时生成的配置与故意无效的 Authtoken 跑到认证阶段，确认客户端读到配置、日志被识别并脱敏、失败后状态为错误且公网地址为空、进程退出且 `runtime/` 中没有遗留配置。**没有真实 cpolar 账号参与这次验证，也没有得到可用的 cpolar 公网地址；首次真实账号在线需要你按上面的引导自行完成。**

NATAPP 同样只验证了真实客户端的失败路径：本次实测使用此前通过官方安装方式取得的 `natapp 3.0.6`；当前版本已删除自动安装器，只允许手动安装后探测。实际控制台以临时配置与明显合成的无效 Authtoken 启动该本地客户端，客户端日志被识别和脱敏，最终进入中文错误提示，临时配置与目录清理，界面、日志和报告中没有该 token。没有用真实账号上线，不能据此声称你的有效凭据一定能通过认证或得到可用公网地址。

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

[`ui-smoke.json`](docs/verification/ui-smoke.json) 是 **2026-12-24 的 Cloudflare Quick 基线**，早于 cpolar 页面加入。`scripts/ui-smoke.js` 现已扩展 cpolar 表单检查，但 2026-12-29 复跑时 Quick 阶段被 Cloudflare `429` 限流，整轮没有完成，因此没有用该次结果覆盖原基线或截图。

cpolar 的浏览器证据来自独立脚本，不依赖 Quick Tunnel 或真实 cpolar 账号：

```bash
node scripts/cpolar-ui-smoke.js
```

它用独立临时数据目录启动控制台，并实际驱动无头 Chrome 检查：官网注册、登录和 Authtoken 引导链接；密码框默认遮罩、`autocomplete=off`，只有显式点击才显示并能重新遮罩；桌面与 390px 窄屏无横向溢出；空 Authtoken 被拦截且不会进入运行页，输入后错误提示清除。随后脚本通过界面提交**明显合成的无效凭据**，等待真实官方客户端下载、认证失败，并核对错误界面、输入框清空、日志中的 `[已隐藏]`、临时配置删除以及凭据没有出现在界面、日志或报告中。18 项检查全部通过，见 [`cpolar-ui-smoke.json`](docs/verification/cpolar-ui-smoke.json) 与两张截图（[引导表单](docs/screenshots/desktop-cpolar.png)、[认证失败](docs/screenshots/cpolar-auth-failure.png)）。它**没有**使用真实 cpolar 账号，也没有验证在线地址或公网回程；自动化单元测试中的 Named/Tailscale/cpolar 仍使用注入的进程替身。

NATAPP 也有独立的真实 Chrome 检查，要求使用手动下载的官方客户端或由 `NATAPP_SMOKE_CLIENT` 指定路径；脚本不会下载或安装客户端：

```bash
node scripts/natapp-ui-smoke.js
```

本次驱动真实 Chrome 的 18 项检查全部通过，见 [`natapp-ui-smoke.json`](docs/verification/natapp-ui-smoke.json) 与两张截图（[引导表单](docs/screenshots/desktop-natapp.png)、[认证失败](docs/screenshots/natapp-auth-failure.png)）。它验证官网注册、登录、我的隧道入口与 16 位 token 引导，密码框遮罩及显式切换，空值与输入错误恢复，桌面和 390px 无横向溢出；随后通过界面提交合成无效 token，等待真实官方客户端拒绝并看到友好错误，同时核对输入框清空、日志 `token=[已隐藏]` 与“已就绪”、临时运行配置清空，以及 token 不出现在界面、日志和报告。**它没有使用真实 NATAPP 有效账号，也没有验证在线成功或公网回程。**

后台脚本的实机验证使用 `start.cmd --no-open`、`restart.cmd --no-open`、`status.cmd` 和 `stop.cmd`：首次启动打印一次性登录地址；重复启动只报告已运行 PID；重启更换 PID、控制台 origin 和一次性地址，旧地址不再有效；停止后后台进程和状态文件消失。自动测试还在隔离目录中独立重跑这些行为，并检查包装脚本可调用。

## 技术结构

```text
bin/local2open.js       可执行入口
src/cli.js              参数、启动、默认浏览器、信号与退出
src/server.js           仅回环 HTTP 控制台：授权、会话、CSRF、CSP、API
src/tunnel-manager.js   隧道状态机：探测、启动、日志解析、重连、取消、停止
src/cloudflared.js      官方客户端下载、版本校验、安装、重试
src/cpolar.js           cpolar 官方下载、ZIP 校验、版本检查、临时 YAML 生成
src/natapp.js           NATAPP 本地客户端探测、配置生成、认证提示与日志解析
src/binaries.js         客户端路径发现
src/providers.js        五种路线参数、在线信号、日志脱敏
src/validation.js       目标、邮箱、Tunnel Token、公开主机名校验
src/network.js          回环目标连通性探测
src/public/             无框架前端（HTML / CSS / 原生 ESM），无构建步骤
examples/demo-site/     用于验证的本地演示站点
scripts/service.js      后台启动、重启、停止、状态与一次性地址交付
scripts/                真实公网、真实浏览器验证与后台控制
start/restart/stop/status.cmd|.sh  一键后台控制入口（Windows 与 POSIX）
test/                   node:test 自动测试
```

- 运行时：Node.js ≥22 内置模块；**0 个第三方运行时依赖**。
- 前端：原生 HTML、CSS、JavaScript，无 CDN、无遥测脚本。
- 持久化：只把下载的客户端放在数据目录；界面可在 `localStorage` 记住上次的路线与本地目标，不保存 Tunnel Token、Authtoken 或会话。cpolar 的临时 YAML 与 NATAPP 的临时 `config.ini` 仅在本次运行期间存在，正常退出时删除。后台 `.run/` 保存日志、含本机随机控制密钥的状态文件与只记录操作进程 PID 的短期锁文件，不含一次性登录地址或隧道凭据。
- 单一活动隧道：管理器一次只允许一条，停止或出错后才能开始下一条。

## 开发

```bash
npm test
npm run test:coverage
npm run check
npm run demo
npm run smoke              # 需要公网；真实 Quick Tunnel
node scripts/ui-smoke.js   # 需要 Chrome/Edge 和公网；真实公网往返
node scripts/cpolar-ui-smoke.js  # 需要网络与 Chrome/Edge；真实客户端、合成无效凭据
node scripts/natapp-ui-smoke.js  # 需要 Chrome/Edge 与本地已安装的官方客户端；合成无效凭据，不自动下载
npm run service:start      # 后台启动，打开新的一次性登录地址
npm run service:restart    # 换新地址并重启；service:stop / service:status 管理
```

欢迎贡献，先读 [CONTRIBUTING.md](CONTRIBUTING.md)。行为变更请同时更新测试、[CHANGELOG.md](CHANGELOG.md) 与相关文档；安全修复请不要先公开细节，按 [SECURITY.md](SECURITY.md) 私下报告。

## 已知限制与后续方向

- `npm start` 仍是本机前台控制台，退出终端后隧道会收回；一键脚本提供轻量化后台进程，但不是系统服务，不支持开机自启、崩溃自动拉起或托盘。`service:start` 的健康检查只接受状态文件里的随机控制密钥并核验 PID/实例，不能代替操作系统层的进程守护。
- 当前管理 Cloudflare、Tailscale、cpolar 与 NATAPP；没有 ngrok、frp、自建反代等适配器。cpolar 走免费随机地址，NATAPP 只有免费试用，不承诺长期或固定域名。NATAPP 尚未用真实有效账号验证上线与公网回程。
- 不支持为 Named、Tailscale、cpolar 或 NATAPP 自动配置上游资源，需要用户先在自己的账号里完成设置；cpolar 与 NATAPP 都需要用户自己注册、登录并复制 Authtoken，NATAPP 还需手动下载并安装官方客户端。
- 本次只在 Windows x64 上做了真实 Cloudflare 公网往返、cpolar/NATAPP 真实客户端的认证失败路径、浏览器端到端验证与后台脚本实机验证；Linux/macOS 有单元测试和平台分支，但未做等价的真实运行验证。GitHub Actions 会在 Linux 与 Windows 上持续跑自动测试。
- 未发布 npm 包或安装器；当前从源码或 `npm install -g .` 使用。

## 许可证与致谢

[MIT](LICENSE) © 2026 贾龙天（namejlt）。

感谢 Cloudflare 的 [`cloudflared`](https://github.com/cloudflare/cloudflared)、[Tailscale Funnel](https://tailscale.com/kb/1223/funnel)、[cpolar 极点云](https://www.cpolar.com/) 与 [NATAPP](https://natapp.cn/) 提供实际隧道能力。Local2Open 是独立开源项目，与 Cloudflare、Tailscale、cpolar、NATAPP 没有隶属或背书关系；使用第三方便受其各自条款约束。
