# MooMole

MooMole 是一个面向 macOS 的轻量桌面客户端，为 [Mole CLI](https://github.com/tw93/Mole) 提供原生风格的图形界面。

> **免责声明**：本项目为独立的非官方项目，**仅供学习和研究使用，由此产生的问题需要用户自行承担风险**。请在执行清理或卸载前核对范围并备份重要数据。
>
> 为尊重 Mole 开发成果，推荐使用 Mole 官方产品：[https://mole.fit/zh/](https://mole.fit/zh/)

## 功能

与内置 Mole CLI 一一对应，直接调用 Mole 执行并复用其安全规则：

- **清理**（`mole clean`）：默认先预览，再核对范围、明确确认后执行。可通过内置 Mole 原生交互管理白名单；内置终端显示原生输出和提示。
- **卸载应用**（`mole uninstall --list`）：真实图标按可见行加载（无法读取时使用通用图标），名称、路径、来源搜索筛选，选中数量及已知大小汇总，先预览再确认。直接卸载前重新读取清单并核对选中应用身份；同名、路径不明确、隐藏选中项及无法精确匹配时禁止直接执行，可使用 Mole 原生选择器。应用与关联文件的具体处理以 Mole 显示的最终预览为准。
- **优化**（`mole optimize`）：预览、复核、执行系统维护，以及原生白名单管理。
- **空间分析**（`mole analyze --json`）：保留本次会话的目录、历史和结果，通过 macOS 文件夹选择器或输入绝对路径、逐级导航，查看占比、最大文件、搜索筛选、取消扫描及 Finder 定位。无法读取或部分扫描会明确提示。
- **系统状态**（`mole status --json`）：CPU、GPU、内存压力、交换空间、内外置磁盘、温度、网络和代理等可用数据；未知值不冒充零值，刷新失败保留上次结果并显示过期提示。
- **历史记录**（`mole history --json`）：按操作类型及结果筛选，展示本地时间和记录明细，独立展示 Mole 删除日志；打开废纸篓。清理永久删除的内容不能恢复。
- **设置**：简体中文 / English / 日本語，系统深浅色，应用与引擎版本，自动检查、静默下载、更新说明、失败重试、明确确认后重启更新；分别展示内置 Mole 引擎、本机独立 CLI、官方上游稳定版及 Homebrew 配方版本。

### 独立 Mole CLI

MooMole 使用随应用签名发行的内置 Mole 引擎，不会被独立 CLI 安装覆盖。设置页读取可识别的本机 Mole CLI 版本（无需启动外部脚本），查询 tw93/Mole 的官方稳定发行与 Homebrew Core 配方版本。检测到 Homebrew 且没有独立 CLI 时，可以明确确认后执行 `brew install homebrew/core/mole`；已有官方 Homebrew 安装可执行 `brew upgrade homebrew/core/mole`，可识别的官方脚本安装则走该安装自身的 `mole update`。其他安装方式保留官方指引，不自动执行不明脚本、夜间版或降级。更新命令通过独立会话的原生终端运行，任务/扫描与更新互斥，完成后重新检测版本。升级可能涉及安装方式所需的依赖和管理员确认。

<https://github.com/tw93/Mole#quick-start> · <https://formulae.brew.sh/formula/mole>

### 操作安全

只使用内置 Mole 原生命令，不替代其扫描、删除、确认、sudo 提示或保护规则，也不自动填写终端输入。GUI 预览结果仅供核对，实际操作时文件、权限及系统状态可能变化，请再次确认 Mole 的实时输出。任务/扫描运行时阻止普通关闭和重启更新；停止先请求正常中止，等待后才允许明确确认强制终止。终端会话编号隔离迟到事件，不把上一任务输入发送给新任务。未引入代理服务、守护进程、数据库或远程遥测。

## 开发与构建

要求 macOS 14+，Node.js 20+，Rust 与 Go 工具链。

```bash
npm install
npm run engine      # 拉取并编译内置 Mole CLI（离线可用 npm run engine -- --offline）
npm run desktop     # 启动开发环境
npm run dmg         # 构建 .app 与 .dmg
npm test            # 签名、候选与上传安全测试
npx playwright install chromium # 首次准备隔离 UI 回归浏览器
npm run test:ui     # 仅使用合成 API 结果，不执行真实清理
npm audit           # 检查锁定的 JavaScript 依赖
npm run audit:rust   # OSV 检查全部锁定的 crates.io 坐标（含跨平台依赖，需按实际目标分析）
```

## 许可与致谢

本项目采用 [GPL-3.0-only](LICENSE) 许可协议。感谢 [Mole CLI](https://github.com/tw93/Mole) 作者与贡献者（许可见 [third-party/Mole-LICENSE](third-party/Mole-LICENSE)）。


## 安全重启更新（0.4.1 起）

新用户默认开启自动检查已公开稳定版本及静默验签下载，已有用户保存的偏好保持不变；用户明确确认后才会重启安装。更新清单以独立 Ed25519 密钥签名，绑定产品、发布标签、提交、架构、DMG 大小及 SHA-512；只读挂载并验证应用标识、版本、架构及 ad-hoc 代码签名。临时网络故障有限次重试，同次下载的续传仅在强 ETag 与精确 Content-Range 一致时启用，最终仍进行完整签名、大小和 SHA-512 校验。

Mole 清理、卸载、优化、扫描进行中禁止重启。助手等待旧应用退出后替换，确认新版 UI 和内置引擎就绪；失败且新版已退出时回滚，状态不确定时保留双方应用，不强制杀进程。Mole 历史、用户文件、WebKit 设置不被覆盖。已验证成功的旧应用保留七天，失败恢复文件不自动清除。安装位置不可写或仍在 DMG 中时使用官方 DMG 手动替换。0.4.0 及更早版本需先手动安装一次 0.4.1。

发行时 `scripts/sign-update.mjs` 对两种架构的最终 DMG 签名，所有草稿附件核验后方可公开；旧版本发现清单在公开后更新。默认在本地使用产品专用私钥签名，GitHub Actions 可手动构建指定架构而无需任何私钥。只有仓库管理员明确选择远程签名时，才配置 `MOOMOLE_SIGN_IN_ACTIONS=true` 变量及专用 Actions Secret `MOOMOLE_OTA_SIGNING_KEY_PKCS8_BASE64`（与内嵌公钥匹配的 PKCS#8 DER Base64）；禁止提交或跨产品复用私钥。

`npm test` 运行签名测试；构建 DMG 后，Apple Silicon 可运行 `npm run test:native-update`，使用独立临时密钥、HOME 和无痕 WebKit 验证原生重启与失败回滚，不执行 Mole 操作。


### 快速发行（默认本地签名）

1. 对已提交的同一源码版本，在 GitHub Actions 的 **Release MooMole** 手动构建 Intel（`target=x64`），同时在 Apple Silicon 本机构建：`npm run engine && npm run release:package -- --stage release-assets arm64 VERSION COMMIT`。也可手动选择 `all` 并下载两个架构的候选包。构建脚本仅构建一次前端，以与 Tauri 一致的 macOS deployment target、release profile 和 custom-protocol 运行 Rust 测试，随后复用缓存打包、只读验证 DMG、架构及应用签名。
2. 等候选 CI 成功后执行 `npm run release:collect -- RUN_ID x64 VERSION COMMIT release-assets`，严格检查同仓库、同提交、成功工作流、原始 ZIP SHA-256 及原生验收凭据，不再构建。若需 ARM 同样使用 `arm64`。无有效候选则重新构建，不复用旧版本安装包。
3. 两种架构均核验后，本地创建并推送新标签；用 `MOOMOLE_LOCAL_SIGNING_KEY_FILE=/path/to/local-private.pem npm run release:sign -- release-assets VERSION COMMIT release-notes/VERSION.md` 本地签名。私钥不上传。进入此目录执行 `shasum -a 512 *.dmg > SHA512SUMS`。
4. 创建未公开草稿后执行 `npm run release:upload -- DRAFT_ID release-assets`。脚本校验标签提交、签名清单及五项附件，并行上传、对已验证附件跳过、不确定结果先查询再重试，不覆盖或删除远端附件；如有未完成 starter 附件，人工确认后处理。所有 GitHub 附件大小和 SHA-256 一致后才手动公开并更新旧版发现清单。

`npm run release:package`（不带 `--stage`）可本地验证未提交修改，不生成可签名候选凭据。候选构建和发布分离，正式标签无需等待再次打包。若本机使用 HTTP(S) 系统代理，确认可访问 GitHub 后可仅针对候选拉取进程设置标准 `HTTPS_PROXY` 环境变量；不硬编码个人代理或改动系统网络，完整产物仍须核对 SHA-256 和原生凭据。

CI 包含 Node 安全测试、npm 高危告警门禁、OSV Rust 锁文件报告以及三语言、深浅色和不同窗口尺寸下的合成 UI 回归；Rust 原生安全测试随发行包构建执行，避免重复编译。OSV 的跨平台依赖或数据库滞后告警需按实际 macOS 目标和上游修复记录核对，不把报告运行成功等同于零漏洞。
