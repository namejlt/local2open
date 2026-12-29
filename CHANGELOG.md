# 更新记录

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。1.0.0 是首个公开版本，1.1.0 是当前推荐版本。

## [1.1.0] - 2026-12-29

### 新增

- 面向国内网络的 **cpolar 免费路线**：内置注册、登录与 Authtoken 官方引导；Authtoken 默认遮罩、可显式切换，提交后立即从输入框清除。首次使用从 cpolar 官网下载并校验官方便携客户端 v3.3.12，也支持 `LOCAL2OPEN_CPOLAR` 使用手动安装的客户端。
- 浏览器表单与错误恢复支持 cpolar；独立的无头 Chrome 验证脚本 `scripts/cpolar-ui-smoke.js` 不依赖 Cloudflare Quick Tunnel。
- 面向国内网络的 **NATAPP 路线**：提供注册、登录、手动下载官方客户端、创建 Web 隧道与 16 位 Authtoken 引导；只探测本地客户端，可用 `LOCAL2OPEN_NATAPP` 指定路径，不自动下载或执行安装脚本。独立的真实 Chrome 脚本 `scripts/natapp-ui-smoke.js` 验证表单、失败、脱敏与清理。截至 2026-12-29，官网展示注册用户免费隧道为永久免费、1 Mbps 与 2 GB/月，随机域名/端口可能更换；实际额度、实名与规则以官网为准。
- **一键后台控制**：根目录新增 `start/restart/stop/status.cmd` 与同名 `.sh`，以及对应的 `npm run service:*`。启动隔离监督进程、打印并打开新的一次性登录地址；重启优雅回收旧隧道并轮换 PID、origin 与登录地址；支持状态检查和安全停止。它们不是系统服务，不支持开机自启或崩溃自动拉起。

### 安全

- cpolar 官方客户端要求明文配置，因此 Authtoken 仅写入数据目录下每次运行独立的临时 YAML（创建模式 `0600`，类 Unix 生效；Windows 由数据目录继承的 ACL 管理），并在停窗、失败、客户端退出或控制台退出时删除。Authtoken 不进入 argv、控制台状态、偏好存储或未脱敏日志；客户端调试输出中的 Token 同样脱敏。
- cpolar 下载仅接受官方 HTTPS ZIP 中预期的单个客户端条目，校验 CRC、大小与版本；与既有客户端一样，没有内建签名或独立固定摘要校验，启动路径不经过 shell。
- NATAPP Authtoken 只写入本次尝试的临时 `config.ini`（创建模式 `0600`，类 Unix 生效；Windows 依赖数据目录 ACL），不进入客户端 argv、环境变量、控制台状态或浏览器存储；成功、失败、退出时清理。官方客户端输出的 `token=…` 与失败消息均脱敏，界面不回显输入。
- **NATAPP 不再执行远程安装脚本：** 本工具不请求 `natapp.cn/get.ps1` 或 `get.sh`，不把 Authtoken 放进发往安装端点的查询参数，也不下载或运行任何来源未经验证的安装器。用户必须自行取得并安装官方客户端；本工具只复用本地已有的 `natapp` / `natapp.exe`，因此不会把凭据交给安装脚本或给远程任意代码执行机会。本地客户端本身没有本项目内建的签名或固定摘要校验，其来源与完整性由用户确认。
- cpolar/cloudflared 首次下载、校验或解压现在可被取消：`stop`、控制台关闭或失败路径会终止校验子进程、中止 HTTP 流转并等待临时文件清理完成，不让准备中的下载在“已停止”后继续落盘或拉起隧道。
- 后台控制状态只写在仓库 `.run/service.json`（类 Unix `0600`，Windows 依赖目录 ACL），包含 PID、实例、origin、端口、日志路径及仅供回环健康检查/停止使用的随机控制密钥，不含一次性登录地址或隧道凭据；监督进程拦截一次性地址，不写入日志。`.run/operation.lock` 串行化并发的启动/停止操作，锁内先核验控制接口与进程是否仍存活；仅确认 PID 已消失才清理陈旧状态，存活但暂未响应时 `start` 拒绝重复启动、`status` 返回非零并保留状态。正常停止删除状态和锁；POSIX 文件权限、日志写入与后台进程控制未在真实 macOS/Linux 完成等价的实机验证。

### 验证

- 自动化：83 项 `node:test` 测试通过，0 失败；`npm run check` 通过。新增覆盖 NATAPP token/配置/只探测本地客户端且不请求安装脚本、日志与状态脱敏、重连清理，cpolar/cloudflared 下载取消与临时文件清理，以及后台并发启动串行化、健康接口无响应时不误删状态、启动幂等、一次性地址单次兑换与失效、重启轮换、停止清理、陈旧状态和包装脚本。
- 真实客户端：Windows x64 上通过控制台下载并启动官方 cpolar v3.3.12，使用合成的无效凭据时到达 cpolar 认证服务并被拒绝（退出码 2，服务端状态 4003），界面显示可行动的失败提示；日志与界面中的凭据均已脱敏，失败后临时 YAML 已删除。**没有真实 cpolar 账号，未验证免费账号的公网往返与配额。**
- 真实浏览器：独立 Chrome 会话验证 cpolar 注册/登录/Token 引导、密码遮罩与显隐、窄屏布局、空凭据拦截、真实客户端失败及清理；报告见 `docs/verification/cpolar-ui-smoke.json`。原 `ui-smoke.js` 的 Cloudflare Quick 基线仍对应 2026-12-24 的成功报告。
- NATAPP 真实客户端与浏览器：2026-12-29 使用此前从官方取得的 Windows x64 `natapp 3.0.6`。历史冒烟曾通过官方安装器取得该客户端；当前版本已删除自动安装链路，只允许手动安装后探测。以合成无效 Authtoken 驱动真实 Chrome 完成 18 项表单、遮罩、窄屏、拒绝、脱敏、清理检查，报告见 `docs/verification/natapp-ui-smoke.json`。**没有真实有效账号，未验证成功上线、公网入口或回程。**
- 后台实机：Windows x64 实际运行 `start.cmd`、`restart.cmd`、`status.cmd`、`stop.cmd`；确认首次返回可用一次性地址、重复启动不换实例、重启更换 PID/origin/登录地址且旧地址失效、停止后状态清除、后台控制与日志不泄露登录地址。macOS/Linux 只运行自动测试与语法检查，未做实机验证。

### 文档与发布

- 重写根目录 README，作为面向用户的项目入口：集中呈现快速开始、五条路线对比、国内注册与登录引导、一键后台脚本、CLI、安全摘要、验证结果与范围限制；把路线细节和完整证据分别移到 `docs/PROVIDERS.md` 与 `docs/VERIFICATION.md`。
- 新增维护者发布流程 `docs/RELEASING.md`，补齐仓库级的缺陷/功能 issue 表单与 PR 模板，统一许可证、包元数据、支持版本与 CHANGELOG。
- 命令行帮助不再引导用户运行尚未发布到 npm 的 `npx local2open`，并补充 NATAPP 国内路线的入口说明。

## [1.0.0] - 2026-12-24

### 新增

- 中文浏览器控制台：待开窗、启动/在线进度、可复制的公网地址、实时日志、错误恢复与窄屏布局，无前端构建步骤。
- `local2open` 命令行：自动选择回环空闲端口、打开默认浏览器、打印一次性本机登录地址、优雅处理 `Ctrl+C`。
- 三条隧道路线：Cloudflare Quick Tunnel、Cloudflare Named Tunnel、Tailscale Funnel。
- 本机管理器：回环目标连通性检查、状态机、真实日志在线识别、健康检查、最多两次重连、停止/退出时的进程树清理。
- 自动准备官方 `cloudflared`：官方 Release 下载、版本校验、用户数据目录安装与进度提示；可用 `LOCAL2OPEN_CLOUDFLARED` 覆盖。
- 本机演示站点与 `npm run smoke` 真实公网验证脚本。
- 无头 Chrome/Edge 真实界面验证脚本 `scripts/ui-smoke.js`，覆盖启动、错误、在线、移动端、停止与未授权门页。
- 中文用户文档、安全策略、贡献指南、行为准则、CI 与 MIT 许可证。

### 安全

- 仅回环控制面、一次性 URL fragment 密钥、`HttpOnly`/`SameSite=Strict` 会话、失败交换限速、同源检查、自定义请求头和 JSON 媒体类型。
- 严格 CSP、禁止嵌入、浏览器安全响应头；日志与动态文本不使用 HTML 注入。
- 子进程参数独立校验并绕开 shell；已知 Tunnel Token、`--token` 等敏感字段脱敏；禁止把控制台自身作为目标。
- 停止与代次校验避免旧进程回调复活已收回的隧道。

### 修复

- Windows 上刚下载的客户端在杀毒/索引短暂占用时可能无法从临时文件改名：安装步骤现在对 `EBUSY`/`EACCES`/`EPERM` 做有限退避重试，并把最终失败明确报告为安装问题，给出 `LOCAL2OPEN_CLOUDFLARED` 的绕过方法，不再误报为网络故障。
- 真实下载进度改为按字节与时间节流，避免长时间等待没有反馈，也避免逐块更新刷屏。
- 浏览器页面中「公开主机名」输入框与在线结果的公网链接曾共用 `public-url` 标识，可能导致在线地址不显示或固定隧道表单读错元素；两者现在使用独立标识，并增加页面唯一标识与脚本引用完整性的回归测试。

### 验证

- 自动化：55 项 `node:test` 测试通过；语法检查通过。
- 真实公网：Windows x64、Node.js 26.15.1、`cloudflared 2026.12.2`；通过控制台建立 Quick Tunnel，公网访问演示页返回 HTTP 200 并含演示标记，停止后旧地址返回 530 且不再含标记。报告见 `docs/verification/live-smoke.json`。
- 真实浏览器：无头 Chrome 驱动实际界面流程，报告与截图见 `docs/verification/ui-smoke.json` 与 `docs/screenshots/`。

### 已知范围

- Named Tunnel 与 Tailscale Funnel 有自动测试（含无效输入、缺失客户端、在线识别和令牌脱敏），本次没有对应真实账号做端到端验证。
- 当前自动下载使用官方 HTTPS 来源与 `--version` 校验，未固定摘要或验证签名；高保证环境应预设自行校验的客户端。
- 暂不支持 ngrok、frp、系统服务、托盘或开机自启。

首次公开版本没有更早版本可比。
