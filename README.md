# MooMole

MooMole 是一个面向 macOS 的轻量桌面客户端，为 [Mole CLI](https://github.com/tw93/Mole) 提供原生风格的图形界面。

> **免责声明**：本项目为独立的非官方项目，**仅供学习和研究使用，由此产生的问题需要用户自行承担风险**。请在执行清理或卸载前核对范围并备份重要数据。
>
> 为尊重 Mole 开发成果，推荐使用 Mole 官方产品：[https://mole.fit/zh/](https://mole.fit/zh/)

## 功能

与内置 Mole CLI 一一对应，直接调用 Mole 执行并复用其安全规则：

- **清理** (`mole clean`)：支持先预览 (`--dry-run`) 再清理，内置终端实时显示 Mole 输出与提示
- **卸载应用** (`mole uninstall`)：列出已安装应用，多选后调用 Mole 移至废纸篓并清理关联残留
- **优化** (`mole optimize`)：支持预览与执行系统维护任务
- **空间分析** (`mole analyze --json`)：按目录逐层查看磁盘占用，支持在 Finder 中定位
- **系统状态** (`mole status --json`)：实时查看健康评分、CPU、内存、磁盘、网络、电池与进程占用
- **历史记录** (`mole history --json`)：查看 Mole 操作历史并快速打开废纸篓恢复已卸载应用
- **设置**：简体中文 / English / 日本語 切换，以及独立签名校验、自动检查、静默下载、确认后重启更新

## 开发与构建

要求 macOS 14+，Node.js 20+，Rust 与 Go 工具链。

```bash
npm install
npm run engine      # 拉取并编译内置 Mole CLI（离线可用 npm run engine -- --offline）
npm run desktop     # 启动开发环境
npm run dmg         # 构建 .app 与 .dmg
```

## 许可与致谢

本项目采用 [GPL-3.0-only](LICENSE) 许可协议。感谢 [Mole CLI](https://github.com/tw93/Mole) 作者与贡献者（许可见 [third-party/Mole-LICENSE](third-party/Mole-LICENSE)）。


## 安全重启更新（0.4.1 起）

MooMole 自动检查已公开稳定版本，可选静默下载，用户明确确认后才会重启安装。更新清单以独立 Ed25519 密钥签名，绑定产品、发布标签、提交、架构、DMG 大小及 SHA-512；只读挂载并验证应用标识、版本、架构及 ad-hoc 代码签名。

Mole 清理、卸载、优化、扫描进行中禁止重启。助手等待旧应用退出后替换，确认新版 UI 和内置引擎就绪；失败且新版已退出时回滚，状态不确定时保留双方应用，不强制杀进程。Mole 历史、用户文件、WebKit 设置不被覆盖。已验证成功的旧应用保留七天，失败恢复文件不自动清除。安装位置不可写或仍在 DMG 中时使用官方 DMG 手动替换。0.4.0 及更早版本需先手动安装一次 0.4.1。

发行时 `scripts/sign-update.mjs` 对两种架构的最终 DMG 签名，所有草稿附件核验后方可公开；旧版本发现清单在公开后更新。默认在本地使用产品专用私钥签名，GitHub Actions 可手动构建指定架构而无需任何私钥。只有仓库管理员明确选择远程签名时，才配置 `MOOMOLE_SIGN_IN_ACTIONS=true` 变量及专用 Actions Secret `MOOMOLE_OTA_SIGNING_KEY_PKCS8_BASE64`（与内嵌公钥匹配的 PKCS#8 DER Base64）；禁止提交或跨产品复用私钥。

`npm test` 运行签名测试；构建 DMG 后，Apple Silicon 可运行 `npm run test:native-update`，使用独立临时密钥、HOME 和无痕 WebKit 验证原生重启与失败回滚，不执行 Mole 操作。


### 快速发行（默认本地签名）

1. 对已提交的同一源码版本，在 GitHub Actions 的 **Release MooMole** 手动构建 Intel（`target=x64`），同时在 Apple Silicon 本机构建：`npm run engine && npm run release:package -- --stage release-assets arm64 VERSION COMMIT`。也可手动选择 `all` 并下载两个架构的候选包。构建脚本仅构建一次前端，以与 Tauri 一致的 macOS deployment target、release profile 和 custom-protocol 运行 Rust 测试，随后复用缓存打包、只读验证 DMG、架构及应用签名。
2. 等候选 CI 成功后执行 `npm run release:collect -- RUN_ID x64 VERSION COMMIT release-assets`，严格检查同仓库、同提交、成功工作流、原始 ZIP SHA-256 及原生验收凭据，不再构建。若需 ARM 同样使用 `arm64`。无有效候选则重新构建，不复用旧版本安装包。
3. 两种架构均核验后，本地创建并推送新标签；用 `MOOMOLE_LOCAL_SIGNING_KEY_FILE=/path/to/local-private.pem npm run release:sign -- release-assets VERSION COMMIT release-notes/VERSION.md` 本地签名。私钥不上传。进入此目录执行 `shasum -a 512 *.dmg > SHA512SUMS`。
4. 创建未公开草稿后执行 `npm run release:upload -- DRAFT_ID release-assets`。脚本校验标签提交、签名清单及五项附件，并行上传、对已验证附件跳过、不确定结果先查询再重试，不覆盖或删除远端附件；如有未完成 starter 附件，人工确认后处理。所有 GitHub 附件大小和 SHA-256 一致后才手动公开并更新旧版发现清单。

`npm run release:package`（不带 `--stage`）可本地验证未提交修改，不生成可签名候选凭据。候选构建和发布分离，正式标签无需等待再次打包。
