<p align="center"><img src="src/logo.png" alt="MooMole 图标" width="84"></p>

<h1 align="center">MooMole</h1>

<p align="center"><a href="README.en.md">English</a> · 简体中文 · <a href="README.ja-JP.md">日本語</a></p>
<p align="center">面向 macOS 的轻量 Mole CLI 非官方桌面客户端。先预览，了解影响，再决定下一步。</p>

> **独立的非官方项目，仅供学习和研究。** 系统操作由 [Mole CLI](https://github.com/tw93/Mole) 执行。执行前请核对范围、备份重要数据，并自行承担风险。推荐使用 [Mole 官方产品](https://mole.fit/zh/)。

## 下载与安装

**0.6.1** · macOS 14 (Sonoma) 或更新版本 · 支持 Apple Silicon 和 Intel。

| Mac 处理器 | 下载 |
| --- | --- |
| Apple Silicon（M 系列、arm64） | [MooMole 0.6.1 DMG](https://github.com/rememberber/MooMole/releases/download/v0.6.1/MooMole-0.6.1-mac-arm64.dmg) |
| Intel（x64） | [MooMole 0.6.1 DMG](https://github.com/rememberber/MooMole/releases/download/v0.6.1/MooMole-0.6.1-mac-x64.dmg) |

[最新发行版](https://github.com/rememberber/MooMole/releases/latest) · [0.6.1 更新说明](release-notes/0.6.1.md) · [SHA512SUMS](https://github.com/rememberber/MooMole/releases/download/v0.6.1/SHA512SUMS)

1. 在 **苹果菜单 → 关于本机** 查看芯片或处理器，下载对应安装包。
2. 如需核对完整性，运行 `shasum -a 512 MooMole-0.6.1-mac-arm64.dmg`（Intel 版替换为对应文件名），与 SHA512SUMS 中对应条目比较。
3. 打开 DMG，将 MooMole 拖入「应用程序」，再打开已安装的应用。不要长期从挂载的磁盘映像中运行。
4. 发行包使用 ad-hoc 签名，并非 Apple Developer ID 签名或公证。若 macOS 阻止打开，请先核实来源及完整性，再参考 [Apple 官方安全打开应用指引](https://support.apple.com/en-us/102445)。不要关闭系统安全保护。

应用已包含所需的 Mole 引擎。**使用已打包客户端无需安装 Homebrew、独立 Mole CLI、Node.js、Rust 或 Go。**

## 界面预览

![MooMole 预览优先的清理界面](docs/screenshots/zh-CN-clean.png)

截图基于当前界面和合成系统/应用数据生成，未执行真实磁盘扫描、卸载或清理。[更多截图与复现方法](docs/screenshots/README.md)。

## 主要功能

| 功能 | 使用流程 |
| --- | --- |
| **清理** | 使用 `mole clean` 先预览，核对输出后确认执行；白名单由 Mole 原生界面管理。 |
| **卸载应用** | 按名称、路径、来源搜索，查看选中应用和已知大小，先预览再确认。执行前重新核对应用身份；同名、不明确或被筛选隐藏的选项禁止直接执行。 |
| **优化** | 使用 `mole optimize` 预览系统维护内容，复核并明确确认；权限提示和白名单交给 Mole。 |
| **空间分析** | 选择文件夹或输入路径，查看占用比例，在 Finder 中定位。大目录每页显示 100 项，搜索和排序覆盖全部结果。支持取消扫描，并提示部分扫描或读取失败。 |
| **系统状态** | 查看可用的 CPU、GPU、内存压力、交换空间、内外置磁盘、温度、网络及代理数据；未知值不冒充零值，过期结果明确提示。 |
| **历史记录** | 筛选本地操作及结果，查看 Mole 删除日志，打开废纸篓。永久删除的内容无法恢复。 |
| **设置** | 简体中文、英文、日文，系统深浅色，独立 CLI 管理、应用版本、更新说明与签名重启更新。 |

## 安全使用

建议从「系统状态」或「空间分析」开始，再选择「清理 → 先安全预览」。查看 Mole 实际输出，核对白名单，仅确认需要处理的项目。预览不是保证：系统状态、权限和文件可能发生变化，无法读取的项目可能不在预览中。清理、卸载前应备份。MooMole 不跳过 Mole 的原生确认，不自动填写终端输入或密码。

若系统拒绝访问，请在「系统设置 → 隐私与安全性」核对所需权限。只有理解且接受其范围时才授予更广泛权限（包括完全磁盘访问权限），不要仅为消除提示而授权。管理员提示由 Mole 发起，需要本人确认。任务/扫描运行时阻止普通关闭或重启安装；停止先请求正常中止，必要时明确确认后才允许强制停止。

系统维护在本地运行，未引入服务、守护进程、应用数据库或远程遥测。应用版本检查及更新下载、Mole 官方发行版和 Homebrew 配方查询、明确请求的独立 CLI 安装/更新需要网络。

## 内置引擎与独立 Mole CLI

当前源码构建的 MooMole 内置固定的 [Mole 1.78.0 源码版本](https://github.com/tw93/Mole/tree/4dd5c5a7cd04e9e3d9f1d7a4c912fc546a0b938b)。经过发行验证的内置引擎仅随 MooMole 应用更新。上游 Mole 的新功能和修复不会自动进入内置引擎。

**设置 → Mole CLI 管理** 分别展示内置引擎、本机可识别独立 CLI、官方上游稳定版和 Homebrew 官方配方版本。它们各自独立查询，而不是同一个版本。独立 CLI 是可选项，不能覆盖内置引擎。

- 已安装 Homebrew 时，可明确确认后执行 `brew install homebrew/core/mole` 或 `brew upgrade homebrew/core/mole`。
- 可识别的官方脚本安装通过自身的 `mole update` 升级；其他安装提供官方指引，不执行不明命令。
- 独立 CLI 不会静默升级；更新走单独终端，期间与其他任务/扫描互斥，退出后重新检测版本，不会自动降级较新或未知版本。

[Mole 官方最新发行](https://github.com/tw93/Mole/releases/latest) · [Homebrew 配方](https://formulae.brew.sh/formula/mole) · [官方安装指引](https://github.com/tw93/Mole#quick-start)

## 应用自动更新

从 0.6.1 起，新用户默认开启自动检查及静默验签下载已公开稳定版。已有用户保存的偏好不变；可在设置中控制检查与下载。启动后及运行期间每小时检查一次。**只有用户明确确认后才会重启安装。**

更新助手独立校验 Ed25519 签名清单、发布身份、架构、安装包大小与 SHA-512，再核验应用及 ad-hoc 签名。等待旧应用退出后，才替换可写安装；确认新版 UI 和内置引擎就绪。如启动失败且新版已退出，则回滚；若状态不确定则保留双方应用，不强制终止进程。Mole 历史、用户文件及 WebKit 设置不会被覆盖。

清理维护在启动后及每 24 小时执行。已验证成功的旧应用保留七天，状态不确定的恢复文件不会自动删除。受保护或不可写的安装目录、在 DMG 中运行时，请通过官方 DMG 手动安装。0.4.0 及更早版本需手动安装一次当前 DMG，安全重启更新从 0.4.1 起提供。

## 开发与贡献

React · TypeScript · Vite · Tauri 2 · Rust · 内置 Mole 和 Go 工具。

构建要求 macOS 14+、Xcode Command Line Tools，Node.js **20.x 中至少 20.19，或 22.12+**，Rust 与 Go。发行工作流固定 Node **24.21.0**、Rust **1.99.0**、Go **1.26.0** 以便复现。

```bash
npm ci
npm run engine      # 准备固定版本 Mole 资源
npm run desktop     # 启动开发环境
npm run dmg         # 构建 .app 与 .dmg
npm test            # 发行工具与签名测试
npx playwright install chromium
npm run test:ui     # 合成 UI 回归，不执行真实清理
npm run audit:rust  # 使用 OSV 核查锁定 Rust 依赖
npm audit           # 检查 JavaScript 依赖
```

`npm run engine -- --offline` 需要已缓存固定 Mole 源码和 Go 依赖。[维护者发行、签名指南](docs/release.md) · [反馈问题](https://github.com/rememberber/MooMole/issues)（提交前脱敏密码、账号、个人路径和真实终端信息）。

## 许可与致谢

[GPL-3.0-only](LICENSE)。感谢 [Mole CLI](https://github.com/tw93/Mole) 作者及贡献者，参见[内置 Mole 许可](third-party/Mole-LICENSE)。MooMole 与 Mole 官方项目无隶属或背书关系。
