# 隧道路线详解

Local2Open 一次只允许一条活动隧道。停止或出错后才能开始下一条。本页说明五条路线的准备、官方入口、参数与验证边界；快速上手见 [README](../README.md)，证据与复现方式见 [VERIFICATION.md](VERIFICATION.md)。

## 怎么选

| 目标 | 推荐路线 | 原因 |
| --- | --- | --- |
| 临时演示、联调，不想注册账号 | Cloudflare Quick | 填地址即用，但地址随机且会变化，不提供可用性保证 |
| 长期使用自己的域名 | Cloudflare Named | 固定主机名，需要 Cloudflare 账号、域名与 Tunnel Token |
| 已有 Tailscale 网络 | Tailscale Funnel | 复用已登录的 Tailscale，固定 `*.ts.net`；需先在客户端与 tailnet 启用 Funnel/HTTPS |
| 国内网络、希望尽量省事 | cpolar 极点云 | 国内路线，客户端可自动准备，需要自己的免费账号 Authtoken |
| 国内网络、愿意手工管理客户端 | NATAPP | 国内路线，客户端手动安装，需要自己的隧道 Authtoken |

> 第三方提供商的网络质量、域名信誉、隐私条款、免费额度、限速、实名要求和地址保留规则都由它们决定。尤其是“免费”不等于“永久固定”“无限流量”或“有 SLA”。本项目不代注册、不登录、不代实名，也不绕过任何限额。

## 环境变量覆盖

| 环境变量 | 说明 |
| --- | --- |
| `LOCAL2OPEN_CLOUDFLARED` | 指向自行下载并校验过的 `cloudflared`，跳过自动下载 |
| `LOCAL2OPEN_TAILSCALE` | 指向 `tailscale` 可执行文件 |
| `LOCAL2OPEN_CPOLAR` | 指向手动准备的 cpolar 客户端，不下载 |
| `LOCAL2OPEN_NATAPP` | 指向手动安装的 NATAPP 客户端 |
| `LOCAL2OPEN_SERVICE_DIR` | 后台脚本的状态/日志目录，默认仓库内 `.run/` |

Windows PowerShell 示例：`$env:LOCAL2OPEN_NATAPP = 'C:\tools\natapp\natapp.exe'`。命令提示符示例：`set LOCAL2OPEN_NATAPP=C:\tools\natapp\natapp.exe`。环境变量只应保存客户端路径，不要把 Authtoken 存进 shell 历史或公开配置。

## Cloudflare Quick Tunnel

填本机地址即可开窗，不需要 Cloudflare 账号。Cloudflare 的免账号 Quick Tunnel 定位是试验和临时使用，**不提供可用性保证**，重新打开后地址会变化；停止后旧地址会失效。

「只让指定邮箱的访客进入」会把邮箱或 `*@example.com` 形式的域通配符传给 `cloudflared` 的 `--allowed-mail`，对应 Cloudflare 提供的受保护 Quick Tunnel。它不能代替你自己应用内的鉴权；对敏感服务请同时做好应用鉴权、限流和数据保护。

首次使用会从 Cloudflare 官方 GitHub Release 下载 `cloudflared` 到 `~/.local2open/bin/` 并校验版本，之后复用。可用 `LOCAL2OPEN_CLOUDFLARED` 指定自行校验的客户端。下载走官方 HTTPS 加版本校验，没有独立的签名或固定摘要校验。

## Cloudflare Named Tunnel

先在 Cloudflare 创建并配置一个 remotely-managed Named Tunnel，把公开主机名映射到本地服务，然后在本控制台填写：

1. **本地服务地址**：用于开窗前连通性检查与界面展示；
2. **Tunnel Token**：Cloudflare 签发的运行凭据；
3. **公开主机名**：例如 `https://app.example.com`。

固定隧道由 `cloudflared tunnel run --token` 按 Cloudflare 侧的 ingress 配置转发。请保证 Cloudflare 中该主机名指向的本地地址与控制台里填写的目标一致；控制台不能替你校验或修改远端路由。

Tunnel Token 仅保存在管理器内存并交给子进程，不写入状态、日志、浏览器存储或终端输出。但官方运行方式要求 Token 出现在子进程 argv 中，本机同用户的其他进程可能从命令行参数看到它。

## Tailscale Funnel

本工具**不会自动下载或登录 Tailscale**。请先自行安装并执行 `tailscale up`，在 tailnet 管理台启用 Funnel 与 HTTPS。控制台探测到 `tailscale` 后运行前景的 `tailscale funnel <本机地址>`，从 Funnel 输出确认固定 `*.ts.net` 地址。首次启用可能需按 Tailscale 提示在浏览器确认；公网端口受 Tailscale 规则约束（443、8443、10000）。

本机没有 Tailscale 环境，真实 Funnel 未做端到端验证；缺失客户端、命令构造、在线识别与失败路径有自动测试。

## cpolar 极点云（国内路线）

cpolar 的客户端可自动准备，但免费套餐需要自己的账号。截至 **2026-12-29**，[cpolar 官方定价页](https://www.cpolar.com/pricing)展示免费版为“永久免费、1 Mbps、随机 URL 二级域名、随机 TCP 端口、HTTP/TCP 隧道、1 个在线客户端进程、每进程 4 个隧道”。这些条款可能调整，以官网和登录后的控制台为准；本项目不承诺永久固定域名、SLA 或无限流量。

1. 在表单选择「国内免费 ✦ 需注册」，打开官方后台的[免费注册](https://dashboard.cpolar.com/signup)页面创建账号；已有账号直接[登录](https://dashboard.cpolar.com/login)。
2. 登录后进入后台左侧「验证」页，复制[你的 Authtoken](https://dashboard.cpolar.com/auth)。它相当于账号钥匙，不要发给别人、贴进截图或提交到 issue。
3. 回到控制台，填本地服务地址，把 Authtoken 粘贴到密码框（默认遮罩，可显式切换），点击「推开这扇窗」。客户端认证成功并分配公网入口后，运行页显示地址、日志与「收回这扇窗」按钮。

### 客户端准备

首次使用会从 `https://www.cpolar.com/static/downloads/releases/3.3.12/` 下载对应平台的官方便携 ZIP 到 `~/.local2open/bin/`，只取出其中的客户端并校验 ZIP 条目 CRC、压缩包大小，再执行 `cpolar version` 确认可用；之后复用。当前固定并实测的是 **v3.3.12**，自动下载覆盖 Windows x64/x86、macOS x64/arm64、Linux x64/x86/arm64/arm；其他平台会提示不受支持，请手动安装后设置 `LOCAL2OPEN_CPOLAR`。这条下载路径没有内建签名或独立固定 SHA-256 校验。

### 临时配置与凭据

cpolar 官方客户端不接受命令行里的 Authtoken，因此本工具在每次启动时生成仅属于该次尝试的临时 YAML：`authtoken` 明文写入数据目录的 `runtime/`，创建模式 `0600`（类 Unix 限制其他用户读取；Windows 不映射为 ACL，依赖数据目录继承的用户权限）；同时设置 `region: cn`、`log: stdout`、`console_ui: false`、`web_addr: 127.0.0.1:0` 与 `inspect: false`。启动路径直接把本地目标写入配置，不经过 shell，也尽量避开常见 4040 管理端口。

正常停窗、出错、客户端退出或控制台退出时会删除该文件；若进程被强杀、断电或系统崩溃，文件可能遗留，请勿分享数据目录。不要把这个临时 YAML、Authtoken 或开启调试的输出发给他人。

### 验证边界

自动测试覆盖配置生成与注入拒绝、下载取消与临时文件清理、Argv 不含 Authtoken、认证失败提示、日志脱敏与重连清理。真实官方 `cpolar 3.3.12` 客户端与 Chrome 已经验证：下载、版本检查、读到配置、发起认证、错误提示、凭据脱敏、进程退出与临时配置清理。验证使用的是**故意无效的合成 Authtoken**，服务器在认证阶段拒绝，隧道未上线。因此本项目**没有做真实有效账号的公网往返验证**，成功在线日志的地址解析也仍需真实账号确认。若长期停在启动中或失败，请查看脱敏后的客户端日志并反馈。

## NATAPP（国内路线）

截至 **2026-12-29**，[NATAPP 官网](https://natapp.cn/#download)展示“免费隧道（注册用户）：永久免费、1 Mbps、2 GB/月、HTTP/TCP/UDP、随机域名或端口、不定时强制更换域名/端口”。其[新手教程](https://natapp.cn/article/natapp_newbie)和[隧道列表](https://natapp.cn/tunnel/lists)可参考。免费额度、是否要求实名、带宽、流量与地址更换规则以官网和登录控制台为准；**不要把免费额度当作固定域名、永久不变或无限流量的承诺**。本项目不代注册、不登录、不代实名，也不绕过限制。

1. 打开 NATAPP 官网[注册账号](https://natapp.cn/register)，已有账号直接[登录](https://natapp.cn/login)。如页面要求手机号、实名或选择套餐，按官方提示操作。
2. 登录后进入[「我的隧道」](https://natapp.cn/tunnel/lists)，创建或打开一条 **Web** 隧道。把隧道本地端口改成你实际服务的端口，使其与控制台里填的本地地址一致。
3. 复制该隧道的 16 位字母数字 **Authtoken**。它不是网页账号密码；不要截图、发给别人或提交到 issue。
4. 在控制台选择「NATAPP」，填本地服务地址，粘贴 Authtoken 并点「推开这扇窗」。认证成功并分配到公网入口后，运行页显示官方地址、日志与「收回这扇窗」。

### 手动准备客户端

本工具不会索取或代填 NATAPP 网页账号密码，也不会把 Authtoken 发给安装端点或执行远程安装脚本。请先在 [NATAPP 官方下载入口](https://natapp.cn/#download)手动下载对应平台的官方客户端并解压到受信任位置。Windows x64 本次实测客户端自报版本 **3.0.6**，文件名 `natapp.exe`。

本工具只探测已存在的本地可执行文件：优先 `LOCAL2OPEN_NATAPP`，也可直接调用 `PATH` 中的 `natapp`，或放在数据目录 `bin/`、`~/natapp/` 等探测路径。找不到时界面会提示手动下载并保留已填设置，不会自动联网取得脚本、安装器或客户端，也不会以测试目的运行任意下载文件。客户端本身没有本项目内建的签名或摘要校验，来源和完整性请自行确认。

### 临时配置与凭据

运行时通过 `-config <临时文件>` 传入仅本次尝试使用的 `config.ini`：`authtoken` 明文写入数据目录的 `runtime/`，模式 `0600`（Windows 依赖目录 ACL）；日志输出到 stdout、级别 `INFO`，避开默认本地管理界面。Authtoken 不进入客户端 argv、环境变量、控制台状态、浏览器存储或本工具发出的 URL。正常停止、认证失败、客户端退出或控制台退出后清理；进程被强杀或断电仍可能遗留，请保护数据目录。

官方客户端的若干日志会回显 `token=…`，本工具会整体替换成 `[已隐藏]`。cpolar 和 NATAPP 都要求客户端临时读取明文配置，因此不能宣传为“凭据从不落盘”；详见 [SECURITY.md](../SECURITY.md)。

### 验证边界

已用真实官方 `natapp 3.0.6` 与真实 Chrome 验证注册/登录/隧道列表链接、16 位 token 引导、密码框遮罩与显式切换、空值拦截、合成无效 Authtoken 被拒绝后的中文提示、界面与日志不回显 token、临时配置清理、桌面及 390px 窄屏布局。自动测试锁定“只探测本地客户端、不请求或执行安装脚本”的边界。

**没有真实有效账号，未验证客户端成功分配公网地址、上线或公网回程；免费额度耗尽、实名不足等真实账号错误需用自己的有效凭据确认。** 若官方客户端行为不同，请保留脱敏后的错误提示反馈。
