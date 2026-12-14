# 照片故事 · Photo Story

把一组照片，写成一册有标题、有故事、有拍摄手法的书 —— 而且能直接拿去打印。

上传照片 → AI 看图写作 → 自动评分挑片 → 编排章节 → 导出 Word / PPT / PDF，或先用内置的「翻页预览」在软件里翻一遍再导。

![照片库](docs/screenshots/gallery.png)

## 下载

> **发布说明（2026-12 起）**：本仓是照片故事的**正式版**仓库，同时发布
> - 电脑版（Windows 安装包，Release tag 不带 `.m`，例如 `v1.0.0.3`；后续 PySide 正式版从 `v2.0.0.0` 起）
> - 手机版（Android APK，Release tag 以 `.m` 结尾，例如 `v0.5.0.0.m`）
>
> 请按 tag 后缀区分平台：不带 `.m` 是电脑安装包，带 `.m` 是手机 APK。
> 内测版（可能不稳定、改数据结构）在 [photo-story-beta](https://github.com/Konxi33/photo-story-beta)；历史版本全部保留在 Releases。

- **国内下载（Gitee，推荐）**：[Releases → latest](https://gitee.com/konxi33/photo-story/releases/latest)，文件名形如 `照片故事-1.0.0.1-安装版.exe`
- **GitHub 下载（备用）**：[Releases → latest](https://github.com/Konxi33/photo-story/releases/latest)，文件名形如 `PhotoStory-1.0.0.1-setup.exe`
- 每个版本都有独立的中文更新日志（Release 说明里就是全文，仓库里也有 `docs/更新日志_<版本>.md`）
- 只提供 0.5.6 及之后的安装包：更早的构建里编译进了旧的 API Key，不再分发

## 它到底做了什么

| 能力 | 说明 |
|---|---|
| AI 看图写作 | 给每张照片生成标题、故事、拍摄手法、标签、氛围；同一张图还能一次要四种写法（文学随笔 / 四字硬句 / 电影纪实 / 隐喻散文诗）后挑一条 |
| 评分 | 六维打分（构图 / 光线 / 调色 / 时机 / 主体 / 技术）+ 总分，模型主观与像素客观混合；先判场景（白天 / 暗调 / 高调 / 逆光…）再评分，夜景烟花不会被误判成「欠曝」 |
| 挑片 | 手动勾选、按分数选、智能精选（高分 + 题材分散）、两两淘汰赛排座次 |
| 编排 | 章节分组、拖拽排序、章题记、呼吸页、自动分章、约页数 |
| 排版导出 | 按真实摄影书规则排：图顶对齐、图注左对齐贴图、参数进书末技术附录、章节≥4 张才占扉页、总览页网格；输出 Word / PPT / PDF，打印级 |
| 翻页预览 | 用与导出完全相同的结构在软件里翻页检查，含装订成帖的页数提醒（4 的倍数） |
| 不丢东西 | 删除先进回收站，可恢复；撤销不再复制原图 |

<table>
<tr>
<td><img src="docs/screenshots/score.png" width="420" alt="评分" /></td>
<td><img src="docs/screenshots/flip.png" width="420" alt="翻页预览" /></td>
</tr>
<tr>
<td><img src="docs/screenshots/themes.png" width="420" alt="主题馆" /></td>
<td><img src="docs/screenshots/export-dialog.png" width="420" alt="导出对话框" /></td>
</tr>
</table>

## 环境要求

- Node.js >= 20.11（开发用；打包后的 exe 自带运行时）
- Windows 10 / 11（Electron 桌面版；纯浏览器跑 `npm run dev` 也行）

## 快速开始

```bash
npm install
npm run dev          # 浏览器开发，http://127.0.0.1:3939
npm run typecheck    # 类型检查
npm run electron:dev # 桌面版开发（带热更新）
```

## 配置 AI

应用「设置 → AI」里填 **Base URL / 模型 / API Key**，或用环境变量兜底：

```bash
cp .env.example .env.local    # 然后填 OPENAI_API_KEY
```

默认按 DeepSeek 配（`https://api.deepseek.com` / `deepseek-flash`，支持图片输入且便宜）。任何兼容 OpenAI Chat Completions 协议、支持 `image_url` 的模型都能用。

> 本仓库**不包含任何 API Key**。你填的 Key 存在本机 `data/ai-config.json`（桌面版在 `%APPDATA%\photo-story\data\`），不会上传。

## 打包

```bash
npm run electron:build   # next build → 复制 standalone → electron-builder 出 NSIS 安装包
```

产物在 `dist-electron/`，并自动归档到 `安装包/<版本>/`（该目录不进仓库）。

## 目录

```
src/app            页面与 API 路由（Next.js App Router）
src/components     UI 与工作台组件（照片网格、预览、编辑器、导出对话框…）
src/config         常量、提示词、Word 排版参数、模块说明
src/lib            db（IndexedDB）、image、ai、export（docx/pptx/pdf）、score、book
src/types          领域类型
electron/          主进程与 preload（窗口、菜单、IPC、文件保存）
scripts/           构建与发版脚本
docs/              截图（docs/screenshots）+ 每个版本的中文更新日志
```

## 技术栈

Next.js 15（App Router，`output: 'standalone'`）· React 19 · TypeScript strict · Tailwind v4 · Radix + 自研 UI · docx / pptxgenjs · IndexedDB（idb）· Electron 33。

## 版本与更新日志

当前版本 **1.0.0.1**。每个版本都有一份中文更新日志，见 `docs/更新日志_<版本>.md`；应用内「更新日志」页也能看。

版本号是四段：**正式大版本 . 内测大版本 . 小版本 . 补丁**（`1.0.0.1` = 正式 1、内测线 0、小版本 0、补丁 1）。第 2 段大于 0 的版本属于内测线，在应用内的更新日志里单独一栏，不会和正式版混在一起。手机版用同一套四段号并加 `m` 后缀（`1.0.0.1.m`）。

## 贡献者

名单见 [CONTRIBUTORS.md](CONTRIBUTORS.md)：[@Konxi33](https://github.com/Konxi33)（发起人）、[@xinshou5792](https://github.com/xinshou5792)。

## 已知限制

- 本地评分是**自写的像素统计**（曝光分位、对比、饱和度、边缘能量），不是 IQA-PyTorch 那类深度模型 —— 要内置 PyTorch 会让安装包多出几百 MB。
- 亚克力窗口材质需要 Windows 11 22H2+。
- 数据存在 IndexedDB：清理浏览器数据 / 重装系统前请用内置的备份或 `.zpgs` 打包导出。

##  License

[MIT](LICENSE)
