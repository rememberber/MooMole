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
- **设置**：简体中文 / English / 日本語 切换，以及手动 DMG 更新检查、下载与 SHA-512 校验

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
