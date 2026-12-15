# viewer — 网页版 PCD 点云查看器

纯静态：无后端、无打包器。本文件夹自包含，可独立部署到 GitHub Pages / nginx / 任意静态服务器。

## 运行

必须经 HTTP(S) 访问（Web Worker + ES module 限制），不能双击 `file://` 打开：

```bash
python3 -m http.server 8080 --directory .
# 浏览器打开 http://127.0.0.1:8080/
```

## 功能

- 拖入 / 「打开文件」按钮加载 `.pcd`（ascii / binary；`binary_compressed` 明确报错并提示转换命令）
- 静态单帧 + 多帧 10 Hz 回放（暂停 / 继续 / 进度条 seek）
- 着色字段切换（含 rgb 真彩）、字段过滤（AND 多行、范围回弹）
- 单击选点 / Z+拖拽框选 / 测距 / 点详情（显示文件原始坐标）
- 相机导航（TrackballControls + WASD / 方向键 / Q/E）、中英切换（右上角按钮，localStorage 记忆）

不支持：实时流 / IMU / 外参面板 / pcap 回放（网页版没有雷达连接）。
拖入多个 PCD 会提示去标定页（同级部署时的 `../calib/`）。

## 文件构成

| 文件 | 作用 |
|---|---|
| `index.html` | 页面骨架与样式 |
| `viewer.js` | 渲染 / 交互主逻辑（three.js） |
| `pcd.js` | PCD 解析器（零依赖，CommonJS，跑在 Worker 里） |
| `pcd-web-worker.js` | Web Worker 入口：Buffer/fs/path shim + `importScripts('pcd.js')`，流式逐帧解码 |
| `api-shim.js` | 浏览器版「主进程」：实现 `window.api` 的 PCD 子集（会话管理 / 10 Hz 回放 / 过滤缓存 / 点详情映射） |
| `web-boot.js` | 页面引导：打开文件按钮、语言切换、等待文案、toast |
| `i18n.js` / `dropdown.js` / `filedrop.js` / `camera-nav.js` / `calib-math.js` | 共享小模块 |
| `vendor/` | three.js r185（MIT，见 `vendor/LICENSE`） |
| `assets/` | 图标（自绘） |

## 实现要点

- **文件入口**：浏览器拿不到 OS 路径。`api.file.path(f)` 把 File 存入注册表并返回 `f.name`，其余字符串逻辑（`.pcd` 后缀判断等）原样工作。
- **整文件读入内存**：`file.arrayBuffer()` 一次读完，fs shim 基于字节数组做 `readSync`；流式逐帧解码逻辑不变（内存里是原始文件字节，不是解码后的列）。>2 GB 文件拒绝。
- **worker 回收**：直接 `terminate()`。
- **缓存防旧**：`index.html` 的 script src / css href 带 `?v=` 内容 hash 查询串，api-shim 转发给 worker URL、worker 转发给 `importScripts('pcd.js')`。**更新脚本时务必一并更新 hash**，否则浏览器可能继续跑旧代码。

## 许可证

自研代码 MIT（仓库根 `LICENSE`）；three.js MIT（`vendor/LICENSE`）。