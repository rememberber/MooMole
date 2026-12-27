import { createContext, useContext } from 'react'
import { shellZh, shellEn, shellJa } from './locales/shell'
import { maintenanceZh, maintenanceEn, maintenanceJa } from './locales/maintenance'
import { dataZh, dataEn, dataJa } from './locales/data-pages'
import { updateZh, updateEn, updateJa } from './locales/update'
import { cliZh, cliEn, cliJa } from './locales/cli'

export type Lang = 'zh-CN' | 'en' | 'ja'

const zh = {
  ...shellZh,
  ...maintenanceZh,
  ...dataZh,
  ...updateZh,
  ...cliZh,
  'nav.clean': '清理',
  'nav.uninstall': '卸载应用',
  'nav.optimize': '优化',
  'nav.analyze': '空间分析',
  'nav.status': '系统状态',
  'nav.history': '历史记录',
  'nav.settings': '设置',

  'common.refresh': '刷新',
  'common.cancel': '取消',
  'common.confirm': '确认',
  'common.stop': '停止',
  'common.back': '返回',
  'common.loading': '正在读取…',
  'common.reveal': '在 Finder 中显示',
  'common.running': '运行中',
  'common.done': '已完成',
  'common.failed': '已结束（退出码 {code}）',
  'common.stopped': '已停止',
  'common.busy': '另一个任务正在运行，请等待它结束。',

  'console.hint': 'Mole 的提示、确认和管理员密码都在这里直接输入。',
  'console.close': '关闭输出',

  'clean.preview': '预览',
  'clean.run': '开始清理',
  'clean.title': '清理系统垃圾',
  'clean.desc':
    'Mole 会查找用户缓存、日志、浏览器缓存、开发工具缓存和废纸篓等可再生成的内容。建议先“预览”查看将处理的范围。',
  'clean.confirm.title': '开始清理？',
  'clean.confirm.body':
    'Mole 会直接删除找到的缓存和日志，这些内容不进入废纸篓、无法恢复。需要系统级清理时，Mole 会请求管理员密码。',
  'clean.whitelist': '如需保护某些路径，可在终端运行 mo clean --whitelist。',

  'optimize.preview': '预览',
  'optimize.run': '开始优化',
  'optimize.title': '系统维护与优化',
  'optimize.desc':
    'Mole 会检查系统健康状况，并执行重建缓存、刷新 DNS、整理启动服务等维护操作。部分操作需要管理员密码。',
  'optimize.confirm.title': '开始优化？',
  'optimize.confirm.body': 'Mole 将执行维护操作，部分项目需要管理员密码。运行中请不要关闭本应用。',

  'uninstall.search': '搜索应用',
  'uninstall.run': '卸载所选（{n}）',
  'uninstall.empty': '没有找到应用',
  'uninstall.confirm.title': '卸载 {n} 个应用？',
  'uninstall.confirm.body':
    'Mole 会列出这些应用及其关联文件，并在下方等待你按键确认。应用会被移到废纸篓，可以从废纸篓“放回原处”。',
  'uninstall.col.name': '应用',
  'uninstall.col.size': '大小',
  'uninstall.col.source': '来源',

  'analyze.overview': '概览',
  'analyze.up': '上一级',
  'analyze.scanning': '正在扫描 {path}…',
  'analyze.empty': '这个位置没有内容',
  'analyze.partial': '部分内容无法读取，大小可能偏小。',
  'analyze.total': '合计 {size}',

  'status.health': '健康评分',
  'status.cpu': 'CPU',
  'status.memory': '内存',
  'status.disk': '磁盘',
  'status.network': '网络',
  'status.battery': '电池',
  'status.trash': '废纸篓',
  'status.processes': '占用最高的进程',
  'status.uptime': '已运行 {t}',
  'status.cores': '{n} 核',
  'status.charging': '充电中',

  'history.empty': '还没有 Mole 操作记录',
  'history.trash': '打开废纸篓',
  'history.note': '卸载的应用会移到废纸篓，可在废纸篓中“放回原处”恢复；清理删除的缓存与日志无法恢复。',
  'history.items': '{n} 项',
  'history.removed': '删除 {n}',
  'history.trashed': '移到废纸篓 {n}',
  'history.skipped': '跳过 {n}',
  'history.failedN': '失败 {n}',
  'history.cmd.clean': '清理',
  'history.cmd.uninstall': '卸载应用',
  'history.cmd.optimize': '优化',
  'history.cmd.purge': '项目清理',
  'history.cmd.installer': '安装包清理',

  'settings.language': '语言',
  'settings.version': '版本',
  'settings.engine': 'Mole 引擎',
  'settings.update': '检查更新',
  'settings.checking': '正在检查…',
  'settings.latest': '已是最新版本',
  'settings.available': '发现新版本 {v}',
  'settings.download': '下载',
  'settings.downloading': '正在下载 {p}%',
  'settings.install': '重启并更新',
  'settings.installHint': '已验证独立签名、大小与 SHA-512。确认后自动替换并重启，旧应用保留七天。',
  'settings.autoCheck': '自动检查更新',
  'settings.autoDownload': '静默下载更新',
  'settings.preparing': '正在准备安全重启…',
  'settings.manualHint': '此安装位置不支持自动替换，请从官方发布页手动安装 DMG。',
  'settings.confirmRestart': '现在重启 MooMole 并安装已验证的新版本？Mole 的操作记录和用户文件不受影响。正在运行的任务必须先结束。启动失败时旧应用会安全保留。',
  'settings.releases': '查看发布页',
  'settings.about': '关于',
  'settings.disclaimer':
    'MooMole 是独立的非官方项目，仅供学习和研究使用，由此产生的问题需用户自行承担风险。请在操作前核对范围并备份重要数据。',
  'settings.thanks': '感谢 Mole CLI 作者与贡献者。为尊重 Mole 的开发成果，欢迎使用 Mole 官方产品：',
}

type Dict = typeof zh
export type Key = keyof Dict

const en: Dict = {
  ...shellEn,
  ...maintenanceEn,
  ...dataEn,
  ...updateEn,
  ...cliEn,
  'nav.clean': 'Clean',
  'nav.uninstall': 'Uninstall',
  'nav.optimize': 'Optimize',
  'nav.analyze': 'Disk Usage',
  'nav.status': 'Status',
  'nav.history': 'History',
  'nav.settings': 'Settings',
  'common.refresh': 'Refresh',
  'common.cancel': 'Cancel',
  'common.confirm': 'Confirm',
  'common.stop': 'Stop',
  'common.back': 'Back',
  'common.loading': 'Loading…',
  'common.reveal': 'Show in Finder',
  'common.running': 'Running',
  'common.done': 'Finished',
  'common.failed': 'Ended (exit code {code})',
  'common.stopped': 'Stopped',
  'common.busy': 'Another task is running. Please wait for it to finish.',
  'console.hint': 'Answer Mole prompts, confirmations and the admin password right here.',
  'console.close': 'Close output',
  'clean.preview': 'Preview',
  'clean.run': 'Clean Now',
  'clean.title': 'Clean up junk',
  'clean.desc':
    'Mole looks for regenerable content such as user caches, logs, browser caches, developer tool caches and the Trash. Preview first to see what will be removed.',
  'clean.confirm.title': 'Start cleaning?',
  'clean.confirm.body':
    'Mole deletes the caches and logs it finds directly. They do not go to the Trash and cannot be restored. Mole asks for the admin password for system-level cleanup.',
  'clean.whitelist': 'To protect specific paths, run mo clean --whitelist in Terminal.',
  'optimize.preview': 'Preview',
  'optimize.run': 'Optimize Now',
  'optimize.title': 'Maintenance & optimization',
  'optimize.desc':
    'Mole checks system health and runs maintenance such as rebuilding caches, flushing DNS and tidying launch services. Some steps need the admin password.',
  'optimize.confirm.title': 'Start optimizing?',
  'optimize.confirm.body': 'Mole will run maintenance tasks; some need the admin password. Keep the app open while it runs.',
  'uninstall.search': 'Search apps',
  'uninstall.run': 'Uninstall ({n})',
  'uninstall.empty': 'No apps found',
  'uninstall.confirm.title': 'Uninstall {n} app(s)?',
  'uninstall.confirm.body':
    'Mole lists the apps and their related files, then waits for you to confirm below. Apps are moved to the Trash and can be put back.',
  'uninstall.col.name': 'App',
  'uninstall.col.size': 'Size',
  'uninstall.col.source': 'Source',
  'analyze.overview': 'Overview',
  'analyze.up': 'Up',
  'analyze.scanning': 'Scanning {path}…',
  'analyze.empty': 'This location is empty',
  'analyze.partial': 'Some items could not be read; sizes may be low.',
  'analyze.total': 'Total {size}',
  'status.health': 'Health',
  'status.cpu': 'CPU',
  'status.memory': 'Memory',
  'status.disk': 'Disk',
  'status.network': 'Network',
  'status.battery': 'Battery',
  'status.trash': 'Trash',
  'status.processes': 'Top processes',
  'status.uptime': 'Up {t}',
  'status.cores': '{n} cores',
  'status.charging': 'Charging',
  'history.empty': 'No Mole operations yet',
  'history.trash': 'Open Trash',
  'history.note':
    'Uninstalled apps go to the Trash and can be put back from there. Caches and logs removed by cleaning cannot be restored.',
  'history.items': '{n} items',
  'history.removed': '{n} removed',
  'history.trashed': '{n} trashed',
  'history.skipped': '{n} skipped',
  'history.failedN': '{n} failed',
  'history.cmd.clean': 'Clean',
  'history.cmd.uninstall': 'Uninstall',
  'history.cmd.optimize': 'Optimize',
  'history.cmd.purge': 'Purge',
  'history.cmd.installer': 'Installers',
  'settings.language': 'Language',
  'settings.version': 'Version',
  'settings.engine': 'Mole engine',
  'settings.update': 'Check for Updates',
  'settings.checking': 'Checking…',
  'settings.latest': 'You are up to date',
  'settings.available': 'Version {v} is available',
  'settings.download': 'Download',
  'settings.downloading': 'Downloading {p}%',
  'settings.install': 'Restart and Update',
  'settings.installHint': 'The independent signature, size and SHA-512 have been verified. Confirm to restart; the previous app is retained for seven days.',
  'settings.autoCheck': 'Automatically check for updates',
  'settings.autoDownload': 'Download updates silently',
  'settings.preparing': 'Preparing safe restart…',
  'settings.manualHint': 'Automatic replacement is not supported in this installation location. Use the official DMG instead.',
  'settings.confirmRestart': 'Restart MooMole and install the verified update? Mole history and user files remain untouched. Finish any ongoing tasks first. The previous app is retained if startup fails.',
  'settings.releases': 'Release page',
  'settings.about': 'About',
  'settings.disclaimer':
    'MooMole is an independent, unofficial project for learning and research only. You use it at your own risk. Review each operation and back up important data.',
  'settings.thanks': 'Thanks to the authors and contributors of Mole CLI. Please support the official Mole product:',
}

const ja: Dict = {
  ...shellJa,
  ...maintenanceJa,
  ...dataJa,
  ...updateJa,
  ...cliJa,
  'nav.clean': 'クリーンアップ',
  'nav.uninstall': 'アンインストール',
  'nav.optimize': '最適化',
  'nav.analyze': 'ディスク使用量',
  'nav.status': 'システム状態',
  'nav.history': '履歴',
  'nav.settings': '設定',
  'common.refresh': '更新',
  'common.cancel': 'キャンセル',
  'common.confirm': '確認',
  'common.stop': '停止',
  'common.back': '戻る',
  'common.loading': '読み込み中…',
  'common.reveal': 'Finder で表示',
  'common.running': '実行中',
  'common.done': '完了',
  'common.failed': '終了（終了コード {code}）',
  'common.stopped': '停止しました',
  'common.busy': '別のタスクが実行中です。終了までお待ちください。',
  'console.hint': 'Mole の確認や管理者パスワードはここで直接入力します。',
  'console.close': '出力を閉じる',
  'clean.preview': 'プレビュー',
  'clean.run': 'クリーンアップ',
  'clean.title': '不要ファイルの削除',
  'clean.desc':
    'Mole はユーザーキャッシュ、ログ、ブラウザキャッシュ、開発ツールのキャッシュ、ゴミ箱など再生成可能な内容を探します。まずプレビューで範囲を確認してください。',
  'clean.confirm.title': 'クリーンアップを開始しますか？',
  'clean.confirm.body':
    'Mole は見つかったキャッシュとログを直接削除します。ゴミ箱には入らず、復元できません。システムレベルの削除には管理者パスワードが必要です。',
  'clean.whitelist': '特定のパスを保護するには、ターミナルで mo clean --whitelist を実行します。',
  'optimize.preview': 'プレビュー',
  'optimize.run': '最適化',
  'optimize.title': 'メンテナンスと最適化',
  'optimize.desc':
    'Mole はシステムの状態を確認し、キャッシュの再構築、DNS のリフレッシュ、起動サービスの整理などを行います。一部は管理者パスワードが必要です。',
  'optimize.confirm.title': '最適化を開始しますか？',
  'optimize.confirm.body': 'メンテナンスを実行します。一部は管理者パスワードが必要です。実行中はアプリを閉じないでください。',
  'uninstall.search': 'アプリを検索',
  'uninstall.run': 'アンインストール（{n}）',
  'uninstall.empty': 'アプリが見つかりません',
  'uninstall.confirm.title': '{n} 個のアプリをアンインストールしますか？',
  'uninstall.confirm.body':
    'Mole がアプリと関連ファイルを表示し、下で確認キーを待ちます。アプリはゴミ箱に移動され、元に戻せます。',
  'uninstall.col.name': 'アプリ',
  'uninstall.col.size': 'サイズ',
  'uninstall.col.source': '入手元',
  'analyze.overview': '概要',
  'analyze.up': '上へ',
  'analyze.scanning': '{path} をスキャン中…',
  'analyze.empty': 'この場所は空です',
  'analyze.partial': '一部の項目を読み取れませんでした。サイズは小さく表示される場合があります。',
  'analyze.total': '合計 {size}',
  'status.health': '健康スコア',
  'status.cpu': 'CPU',
  'status.memory': 'メモリ',
  'status.disk': 'ディスク',
  'status.network': 'ネットワーク',
  'status.battery': 'バッテリー',
  'status.trash': 'ゴミ箱',
  'status.processes': '負荷の高いプロセス',
  'status.uptime': '稼働 {t}',
  'status.cores': '{n} コア',
  'status.charging': '充電中',
  'history.empty': 'Mole の操作履歴はまだありません',
  'history.trash': 'ゴミ箱を開く',
  'history.note':
    'アンインストールしたアプリはゴミ箱から元に戻せます。クリーンアップで削除したキャッシュとログは復元できません。',
  'history.items': '{n} 項目',
  'history.removed': '削除 {n}',
  'history.trashed': 'ゴミ箱へ {n}',
  'history.skipped': 'スキップ {n}',
  'history.failedN': '失敗 {n}',
  'history.cmd.clean': 'クリーンアップ',
  'history.cmd.uninstall': 'アンインストール',
  'history.cmd.optimize': '最適化',
  'history.cmd.purge': 'プロジェクト整理',
  'history.cmd.installer': 'インストーラ整理',
  'settings.language': '言語',
  'settings.version': 'バージョン',
  'settings.engine': 'Mole エンジン',
  'settings.update': 'アップデートを確認',
  'settings.checking': '確認中…',
  'settings.latest': '最新バージョンです',
  'settings.available': '新しいバージョン {v} があります',
  'settings.download': 'ダウンロード',
  'settings.downloading': 'ダウンロード中 {p}%',
  'settings.install': '再起動して更新',
  'settings.installHint': '独立署名・サイズ・SHA-512 を検証済みです。確認後に再起動し、旧アプリは7日間保持します。',
  'settings.autoCheck': 'アップデートを自動確認',
  'settings.autoDownload': 'バックグラウンドでダウンロード',
  'settings.preparing': '安全な再起動を準備中…',
  'settings.manualHint': 'このインストール場所では自動置換できません。公式 DMG から手動で更新してください。',
  'settings.confirmRestart': '検証済みの新バージョンをインストールして再起動しますか？Mole の履歴とユーザーファイルは変更しません。実行中のタスクを終了してください。起動に失敗した場合も旧アプリを保持します。',
  'settings.releases': 'リリースページ',
  'settings.about': 'このアプリについて',
  'settings.disclaimer':
    'MooMole は独立した非公式の学習・研究向けプロジェクトです。利用は自己責任でお願いします。操作内容を確認し、重要なデータをバックアップしてください。',
  'settings.thanks': 'Mole CLI の作者と貢献者に感謝します。Mole 公式製品もぜひご利用ください：',
}

const dicts: Record<Lang, Dict> = { 'zh-CN': zh, en, ja }

export function detectLang(): Lang {
  let saved: string | null = null
  try { saved = localStorage.getItem('lang') } catch { /* private storage unavailable */ }
  if (saved === 'zh-CN' || saved === 'en' || saved === 'ja') return saved
  const nav = navigator.language.toLowerCase()
  if (nav.startsWith('zh')) return 'zh-CN'
  if (nav.startsWith('ja')) return 'ja'
  return 'en'
}

export function translator(lang: Lang) {
  const dict = dicts[lang]
  return (key: Key, vars?: Record<string, string | number>) =>
    dict[key].replace(/\{(\w+)\}/g, (_, k) => String(vars?.[k] ?? ''))
}

export type T = ReturnType<typeof translator>

export const I18n = createContext<{ lang: Lang; t: T; setLang: (l: Lang) => void }>({
  lang: 'zh-CN',
  t: translator('zh-CN'),
  setLang: () => {},
})

export const useI18n = () => useContext(I18n)

export const officialUrl = (lang: Lang) => (lang === 'zh-CN' ? 'https://mole.fit/zh/' : 'https://mole.fit/')
