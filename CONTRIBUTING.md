# 参与贡献

感谢你愿意让 Local2Open 更可靠、更好用。这是一个以中文用户为主要对象、运行时零依赖的本机工具；小而清楚的修复和真实的测试非常受欢迎。

## 开始之前

- 安全漏洞不要开公开 issue，请按 [SECURITY.md](SECURITY.md) 私下报告。
- 一般缺陷与改进可以先开 issue 描述场景、操作系统、Node.js 版本、实际与预期行为。提交前搜索是否已有相同问题。
- 对较大的新功能（例如新增隧道提供商、改变进程模型或引入构建步骤）请先开 issue 对齐范围，避免一次性写了很大的 PR 才发现方向不一致。
- 参与即表示遵守 [Code of Conduct](CODE_OF_CONDUCT.md)。

## 本地开发

需要 Node.js 22 或更新版本。运行时没有第三方依赖，测试也只有 Node.js 内置模块。

```bash
git clone https://github.com/namejlt/local2open.git
cd local2open
npm test
npm run check
npm start
```

本地演示站点与真实隧道验证：

```bash
npm run demo               # 终端一，启动 http://127.0.0.1:4173
npm start                 # 终端二
npm run smoke             # 需要公网与已安装/可下载的 cloudflared
node scripts/ui-smoke.js  # 需要公网与 Chrome/Edge
node scripts/cpolar-ui-smoke.js  # 需要网络与 Chrome/Edge；会下载官方客户端，不使用真实账号
node scripts/natapp-ui-smoke.js  # 需要网络、Chrome/Edge 与已取得的官方客户端；只用合成无效 token
```

真实公网脚本会创建临时 Quick Tunnel，并在结束时尝试停止；它不会使用你的 Cloudflare 账号，但会把本地演示站点临时暴露到随机公网地址（内容仅演示页，不含凭据）。`ui-smoke.js` 需要本机 Chrome 或 Edge，可用 `CHROME_PATH` 指定。它们不是普通单元测试，PR 不要求每次都运行；若改动影响真实生命周期，请在 PR 中附上报告。

`cpolar-ui-smoke.js` 不需要 Cloudflare 或 cpolar 账号：它会从官网下载官方客户端到临时数据目录，用明显合成的无效 Authtoken 验证真实认证失败、错误界面、日志脱敏与临时配置清理，独立输出 `docs/verification/cpolar-ui-smoke.json`。它不验证真实账号上线或免费额度；不要为跑通脚本提交真实凭据。

`natapp-ui-smoke.js` 需要先通过 `NATAPP_SMOKE_CLIENT` 指向已取得的官方 `natapp` / `natapp.exe`，或确保数据目录已有可用客户端；脚本把它复制到隔离临时数据目录，再启动真实 Chrome。它只提交明显合成的无效 Authtoken，验证引导、遮罩、拒绝、脱敏与清理，输出 `docs/verification/natapp-ui-smoke.json`；不会代注册或使用网页账号密码。提交有效凭据、截图真实账号控制台或分享含 token 的日志均不接受。

后台脚本由 `scripts/service.js` 与 `test/service.test.js` 覆盖。实机试用 `npm run service:start` / `service:restart` / `service:stop` / `service:status`；自动测试使用 `LOCAL2OPEN_SERVICE_DIR` 和短期临时目录，不触碰你的 `~/.local2open` 或默认 `.run`。修改监督进程、状态格式、包装脚本或退出清理时，也要在 Windows 或类 Unix 的真实终端验证后台 PID、一次性地址轮换与停止行为，并注意不要把 `.run/`、日志或编辑器目录加入提交。

## 修改原则

- **保持零运行时依赖。** 标准库能解决就不要新增包。确有强理由时先讨论，并考虑供应链、离线使用和安装体验。
- **不要绕过安全边界换取便利。** 不把控制台改为监听 `0.0.0.0`，不引入内联脚本或 `innerHTML` 处理不可信文本，不记录 Tunnel Token 或启动密钥，不对用户输入使用 shell 拼接。详见 [SECURITY.md](SECURITY.md)。
- **真实验证优先。** 只拉起进程不等于隧道可用；只返回 HTML 不等于浏览器流程正确。新状态或提供商应说明如何确认真实在线，失败时如何收敛。
- **失败要说人话。** 新的失败模式需要有明确中文错误、可行动的建议，同时保留足够诊断细节。不要把网络问题错误归因成用户配置，反之亦然。
- **小步、聚焦、可回滚。** 把重构和功能分开；避免无关的格式重排。保留现有 API 与命令的向后兼容，破坏性变更需要先在 issue 讨论并写入 CHANGELOG。

## 测试与检查

提交 PR 前至少运行：

```bash
npm test
npm run check
```

行为变化需要相应测试。优先用 Node.js 内置的 `node:test`、`assert/strict` 和明确的进程/网络替身；新测试应覆盖拒绝路径、清理、竞态或失败原因，而不只是快乐路径。不要为了通过测试而伪造浏览器或真实第三方的结果；受环境限制没验证的内容如实写“未验证”。

覆盖率可作为发现遗漏的线索，不是目标本身：

```bash
npm run test:coverage
```

若改动 README 中的验证数字、截图、支持平台或功能范围，请同步实测并更新相关文件。CHANGELOG 由维护者在发布时汇总；较大的变更可以在 PR 描述中提醒。

## 提交与 PR

1. 从最新的 `main` 建一个短分支，例如 `fix/windows-rename-busy`。
2. 一个 PR 解决一个主题。提交信息尽量使用祈使句说明“做了什么”，例如 `fix: retry cloudflared rename on Windows sharing violations`。
3. 说明动机、实现取舍、测试命令与真实结果；UI 改动附前后截图。
4. 确认没有提交个人日志、Token、真实账号信息、临时二进制或编辑器缓存。
5. 维护者可能请求小幅调整；请回应审查意见而不是无说明地重写历史。不需要签署 CLA，你保留自己贡献的版权，并以 MIT 许可证授权项目分发。

CI 会在 Linux 与 Windows 的多个 Node.js 版本运行自动测试和语法检查。真实公网隧道与浏览器测试因依赖网络、第三方与桌面 Chrome，不在常规 CI 中运行。

## 文档

用户文档使用简体中文与清楚的技术术语，命令、字段名和错误码保持原样。涉及第三方服务时，避免承诺本工具无法保证的可用性、配置效果或账号策略；把已验证和未验证的范围分开写。
