# Electron 桌面版

将 TypeWords 包装为 Windows / macOS / Linux 桌面应用。

## 技术方案

- `pnpm generate` 产出纯静态站点(`.output/public`,本项目无 server 端,数据存于本地 IndexedDB)
- Electron 主进程通过自定义协议 `app://typewords` 加载静态目录,未命中路径回退 `index.html`(SPA fallback),刷新与深链均可用
- `electron-builder` 打包,Windows 默认产出 NSIS 安装包 + 便携版

## 目录结构

```
electron/
  main.js          # 主进程:协议加载/窗口管理/外链系统浏览器打开/窗口状态记忆/单实例/TTS IPC
  preload.js       # 渲染层能力注入(window.desktopTTS)
  tts.js           # TTS 桥:常驻 PowerShell(System.Speech/SAPI)进程管理
  tts-worker.ps1   # TTS 工作进程:声色枚举/合成播放/状态查询(打包时 asarUnpack)
  build/icon.png   # 应用图标(构建资源)
electron-builder.yml  # 打包配置
release/           # 打包产物(gitignore)
```

## TTS 例句发音(桌面版专属,双引擎)

Electron 的 `speechSynthesis` 只暴露 WinRT 声色(通常仅中文),拿不到 SAPI 层的英文声色,
导致设置页显示"浏览器暂无可用声色"。桌面版按优先级使用两个本地引擎:

1. **sherpa-onnx 神经引擎(主力)**:内置 vits-piper 声学模型(Amy 女声/Ryan 男声,en-US),
   完全离线的神经网络合成,质量远超系统声色;合成结果按文本+语速磁盘缓存(重复句子零延迟)
2. **SAPI 桥(兜底)**:常驻 PowerShell System.Speech,系统声色(如 Zira en-US)

- 设置 → 声音设置 → TTS 声色 可选择/试听,神经声色排最前
- 渲染层优先神经引擎 → 失败回退 SAPI → 再回退 Web 原生 speechSynthesis
- 声色偏好按 `windows+electron` 键存储,不与浏览器版设置冲突

引擎二进制与模型(~157MB,已 gitignore)用 `node scripts/download-tts-engines.mjs` 重建
(HuggingFace/GitHub 失败自动切 hf-mirror);新增声色:编辑 `electron/tts.js` 的
SHERPA_VOICE_META 并在下载脚本里加模型。

## 常用命令

```bash
# 开发(先起 web dev server,再开 Electron 连 localhost)
pnpm dev
pnpm electron:dev

# 生成静态站点并直接用 Electron 运行
pnpm electron:start

# 打 Windows 包(release/TypeWords-Portable-*.exe 与 TypeWords-Setup-*.exe)
pnpm electron:build

# 其他平台:改 electron-builder.yml 的 win.target 或运行
npx electron-builder --mac   # 需在 macOS 上
npx electron-builder --linux
```

## 调试

- `ELECTRON_DEBUG=1 electron .` —— 在终端输出渲染进程 console 与页面加载日志
- `ELECTRON_SCREENSHOT=xxx.png electron .` —— 页面加载完成后自动截图
- `ELECTRON_START_PATH=setting?index=4 electron .` —— 指定启动页
- `ELECTRON_USER_DATA=dir electron .` —— 独立数据目录,绕过单实例锁起第二实例
- `node electron/tts.js` —— TTS 桥自测(列声色并播放一句英文)

## 已知边界

- 无代码签名证书,Windows SmartScreen 可能提示"未知发布者",需手动允许
- ServiceWorker 在 `app://` 协议下不注册(仅影响离线缓存,学习数据存 IndexedDB 不受影响)
- 依赖在线接口的功能(如百度翻译)在桌面版中行为与官网静态版一致
