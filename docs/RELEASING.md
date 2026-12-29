# 发布流程

本页面向维护者，目标是在不泄露本机凭据的前提下，让每个版本可复现、可审查、可回退。Local2Open 遵循[语义化版本](https://semver.org/lang/zh-CN/)：补丁修行为缺陷，次版本增加向后兼容的能力，主版本才允许破坏兼容。

当前发布渠道是 **GitHub 源码与 GitHub Releases**。npm 中央仓库发布尚未配置，不应在 README 或徽章中把源码发布写成 npm 已发布；若将来启用，应另行配置可信发布（npm Trusted Publishing/OIDC）并更新本页。

## 1. 发布前检查

在待发布的 `main` 上确认工作区、提交与 CI 状态：

```bash
git status --short
git fetch origin
git log -1 --oneline
npm test
npm run check
npm pack --dry-run
```

要求：

- 工作区没有未预期改动；`.run/`、日志、下载的客户端、临时配置、截图草稿、真实 token 与一次性登录地址都未进入提交或压缩包。
- `npm test` 全部通过；`npm run check` 通过。需要时运行 `npm run test:coverage`，但覆盖率不是目标本身。
- 改动涉及真实客户端、浏览器或后台进程时，在 Windows 或相应平台复跑并更新 [VERIFICATION.md](VERIFICATION.md)。没有真实账号就写未验证，不能用替身结果冒充在线成功。
- 检查 `npm pack --dry-run` 清单只包含预期文件。不要把 `npm pack` 生成的 `.tgz` 提交到源码树；产物用于 GitHub Release 附件或临时验证，放仓库外临时目录。
- GitHub Actions 的 `ubuntu-latest` / `windows-latest` × Node 22/24/26 矩阵通过。若 Actions 尚未完成，不要提前宣布 CI 绿。

## 2. 版本、变更记录与元数据

- 在 `package.json` 更新 `version`；同时核对 `repository`、`bugs`、`homepage`、`author`、`license`、`engines` 与 `keywords`。
- 将 `CHANGELOG.md` 的 `[未发布]` 改为 `[版本号] - YYYY-MM-DD`，按新增、修复、安全、文档、验证归纳；发布后再开新的 `[未发布]`。
- README 徽章、当前版本与验证数字要和 `package.json`、CHANGELOG、报告一致；`LICENSE` 与 README 版权归属信息一致。
- `SECURITY.md` 的“支持的版本”要包括新版本线；不再支持旧线时明确写出。
- 路线、套餐、官网链接与 API 行为是外部依赖，发布前重新核对；对第三方“免费”描述保留核验日期与“以官网为准”，不要保证永久、速度或额度。

## 3. 提交与标签

```bash
git add README.md docs package.json CHANGELOG.md SECURITY.md .github
git diff --cached --check
git diff --cached --stat
git commit -m "docs: curate README and prepare v1.1.0 release"
git push origin main
```

提交信息使用祈使式短标题（如 `feat:`, `fix:`, `docs:`, `test:`）。标签打在已验证的发布提交上：

```bash
git tag -a v1.1.0 -m "Local2Open v1.1.0"
git push origin v1.1.0
```

确认 `git rev-parse v1.1.0^{commit}` 与 `origin/main` 指向同一提交，`git ls-remote --tags origin` 可见标签。不要移动已公开的版本标签；发现产物错误应发新补丁版本。

## 4. GitHub Release

[`.github/workflows/release.yml`](../.github/workflows/release.yml) 由版本标签触发，在 CI 的 ubuntu-latest 与 windows-latest × Node 22/24/26 全部通过后自动生成 GitHub Release：

- 从标签重新检出源码，核对 `vX.Y.Z` 与 `package.json.version` 一致；
- 运行 `npm test` 与 `npm run check`；
- 运行 `npm pack` 生成源码安装包 `.tgz`，生成 `.sha256` 校验文件；
- 以标签为说明来源、使用自动生成的源码归档与安装包附件创建正式 Release。

发布前应验证标签触发的全部 job 成功、附件存在并核对 SHA-256；百度/国内加速镜像不是官方附件。不要手工上传未验证的二进制，也不要绕过 tag 与 package.json 一致性检查。

## 5. 发布后核验

- GitHub Release 页面无 Draft 标记，tag、提交 SHA、标题与日期正确；源码 ZIP/tar.gz 与 npm 兼容安装包附件可下载，SHA-256 校验一致。
- 标签触发的发布工作流与主分支 CI 都成功；如失败，保留日志并以补丁版本修复，不覆盖原标签。
- `npm pack --dry-run` 的 `name@version` 与发布一致；本地安装产物可运行 `local2open --version` 和 `local2open --help`。
- 回读 README 的相对链接、截图与 docs 链接。GitHub 页面和 `npm pack` 的包内路径都要能解析。
- 若 npm 尚未发布，继续保持“通过 GitHub 源码/Releases 获取”的表述；不要仅在界面或聊天中含糊提一下。

## 回滚

对刚推送且尚未公开的提交，可用 revert PR/提交而不是强推共享分支。已公开版本不删除标签；发现漏洞或严重回归时，优先发补丁并依据 [SECURITY.md](../SECURITY.md) 协调披露。不得在回滚中泄露导致问题的 token 或完整利用细节。
