# 更新记录

本项目遵循 [语义化版本](https://semver.org/lang/zh-CN/)。1.0.0 是首个公开版本。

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
