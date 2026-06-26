# G · Cut

macOS 视频分镜与关键帧抓取工具。两种工作模式：

- **场景变化** — 自动识别镜头切，按段批量导出 GIF / MP4
- **关键帧** — 完整视频时间轴 + 拖动预览 + 右键截单帧（PNG / JPG）

## 系统要求

- **macOS 11+**（Apple Silicon / Intel 均可）
- **ffmpeg / ffprobe** 必须在 PATH 中
  - 安装：`brew install ffmpeg`
  - 程序按以下顺序查找：`$GIFCUT_FFMPEG` 环境变量 → `/opt/homebrew/bin` → `/usr/local/bin` → `/usr/bin`

## 使用

打开 `G · Cut.app`，**拖入视频**到窗口或点右上「选择视频」。

支持格式：`mp4 / mov / m4v / mkv / webm / avi`

### 场景变化模式（默认）

1. 拖入视频 → 自动识别分镜，左侧列出每段
2. 勾选要导出的段
3. 顶部选 **GIF / MP4**（可同时勾），调分辨率 / FPS / MP4 质量 / 是否含音频
4. 选输出目录，点「导出」

每段在右侧时间轴里可以**拖蓝色 handle** 精修起止；按下空白处可 scrub 预览；右键空白处单独保存当前帧。

### 关键帧模式

切到顶部「关键帧」。如果有视频和输出目录，**进入即自动跑一遍**：
- 后台跑场景检测拆分镜
- 每段挑直方图最稳定（最清晰静止）的一帧 → JPG / PNG
- 全部保存到输出目录 + 左侧列出

不满意时：
- 左侧每张 **🗑** = 删除（连同磁盘文件）
- 中间播放器拖动底部时间轴 = scrub 预览
- **底部时间轴右键** = 截取那一帧补充到列表
- 顶部「自动截取」可手动再跑一次
- 顶部「截取当前帧」用当前播放位置截一张

参数：JPG / PNG、图片宽度（480 ~ 3840）、JPG 质量。设置自动持久化。

## 关键设计

| | 场景变化 | 关键帧 |
|---|---|---|
| 输入 | 视频 | 视频 |
| 分析 | scene 切换检测 | 不分析（手动）或场景检测后选静帧（自动） |
| 输出 | GIF / MP4 片段 | PNG / JPG 单帧图片 |
| 分辨率 | 跟视频 width（GIF 和 MP4 共享） | 独立 imageWidth |
| FPS | GIF 可调；MP4 跟原视频 | — |

## 抗黑帧

老版本 GIF/MP4 偶有第一帧黑屏（ffmpeg seek 落在 GOP 中间吐半解码帧）。当前实现：

- `trim` filter 在 video graph 内部精确切，**不依赖 -ss seek 精度**
- input seek 到段前 5s 做 decoder 预热
- `+genpts +discardcorrupt + avoid_negative_ts make_zero` 重整时间戳
- `-hwaccel none` 禁用 macOS VideoToolbox 硬解（部分视频硬解开头有 1-2 帧不完整）

视频本身的 fade-in 黑帧（源就是黑的）无法救，需要在时间轴上手动把起点往后挪几帧。

## 开发

```bash
# 装依赖
npm install
# 装 Rust toolchain（已有则跳过）
brew install rust
# dev 启动（带 hot reload）
npm run desktop
# 构建 .app
npm run tauri -- build --bundles app
# 构建 .dmg（可分发）
npm run tauri -- build --bundles dmg
```

产物路径：`src-tauri/target/release/bundle/macos/G · Cut.app` (或 `dmg/`)

## 目录结构

```
切动/
├── src/                       前端 React
│   ├── VideoTool.tsx          主组件，按 mode 分发
│   ├── components/
│   │   ├── TopBar.tsx         顶部品牌 + 模式切换 + 选择/清空
│   │   ├── StatusBar.tsx
│   │   ├── ExportPanel.tsx    导出参数面板（按 mode 切换布局）
│   │   ├── ShotList.tsx       场景模式：左侧镜头列表
│   │   ├── ShotEditor.tsx     场景模式：右侧编辑器（段循环预览 + Timeline）
│   │   ├── Timeline.tsx       段时间轴（handle 拖起止 + scrub + 右键存帧）
│   │   └── KeyframeWorkspace.tsx  关键帧模式：左截图列表 + 中完整播放 + 底完整时间轴
│   ├── state/useVideoToolState.ts  单 useReducer + localStorage 持久化
│   ├── lib/tauri.ts           前后端桥
│   └── styles.css
└── src-tauri/                 Rust 后端
    ├── src/
    │   ├── lib.rs             Tauri builder + command 注册
    │   ├── commands/
    │   │   ├── detect.rs            detect_video_shots
    │   │   ├── export.rs            export_shot_segments (GIF/MP4)
    │   │   └── export_images.rs     export_shot_images / save_single_frame / delete_captured_file
    │   ├── ffmpeg/
    │   │   ├── locate.rs            ffmpeg/ffprobe 路径解析
    │   │   ├── probe.rs             ffprobe 元数据
    │   │   ├── scene.rs             scene 切换检测
    │   │   ├── keyframe.rs          scene + thumbnail 静帧选取
    │   │   ├── thumb.rs             缩略图抽帧（含 thumbnail filter best frame）
    │   │   ├── gif.rs               GIF 双 pass：临时 mp4 → palettegen → paletteuse
    │   │   └── mp4.rs               libx264 + trim filter 抗黑帧
    │   ├── types.rs                 serde 类型
    │   └── error.rs
    ├── tauri.conf.json
    └── capabilities/default.json
```

## 已知限制

- 关键帧模式下中间预览的 `<video>` 用浏览器原生解码，部分 HEVC / H.265 在 Webview 里可能不能播（macOS Safari 一般可以）。后端走 ffmpeg 抽帧不受影响
- 中文/特殊字符路径的视频文件部分情况下 ffmpeg 报错——尽量放在英文路径下
- 视频本身的黑场无法自动跳过，需要手工调起止
