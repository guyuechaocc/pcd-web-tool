# calib — 网页版外参标定

纯静态：无后端、无打包器。本文件夹自包含，可独立部署到 GitHub Pages / nginx / 任意静态服务器。

## 运行

必须经 HTTP(S) 访问（Web Worker + ES module 限制），不能双击 `file://` 打开：

```bash
python3 -m http.server 8080 --directory .
# 浏览器打开 http://127.0.0.1:8080/
```

## 功能

- 拖入多个 `.pcd` / 「添加 PCD」多选（ascii / binary；`binary_compressed` 明确报错）
- 多朵云按各自文件坐标叠加（首文件 center 作共享原点），每朵云独立「变换」预览勾选
- 单击点云依次采集「源点 → 目标点」/ 手动输入点对 / 拾取按钮
- Horn 四元数求解刚体变换（≥3 对），矩阵 ⇄ xyz/rpy 三处双向同步（rpy = ZYX 内旋、度）
- 残差表（RMS / 最大误差 / 逐对误差）、导出 JSON / TXT（**浏览器下载**）
- 相机导航（TrackballControls + WASD / 方向键 / Q/E）、中英切换（右上角按钮）

上限：**8 朵云 / 总点数 20M**。不支持从雷达实时抓帧（网页版没有雷达连接）。

## 文件构成

| 文件 | 作用 |
|---|---|
| `index.html` | 页面骨架与样式 |
| `calib.js` | 标定主逻辑（点云叠加 / 取点 / 求解 / 预览 / 导出） |
| `calib-math.js` | 纯数学：Horn 求解、rpy ⇄ 矩阵、残差 |
| `pcd.js` | PCD 解析器（零依赖，CommonJS，跑在 Worker 里） |
| `pcd-web-worker.js` | **全量解析** Worker 变体（标定要多帧叠加）：协议只有一条 `parse`，一文件一 worker、解析完即 terminate |
| `api-shim.js` | 浏览器版「主进程」：串行加载队列 / 8 朵 / 20M 预算 / 共享原点 / `[x,y,z,0]` 组包；导出改 Blob 下载、「添加 PCD」改 hidden input |
| `web-boot.js` | 页面引导：语言切换、toast |
| `i18n.js` / `camera-nav.js` | 共享小模块 |
| `vendor/` | three.js r185（MIT，见 `vendor/LICENSE`） |
| `assets/` | 图标（自绘） |

## 实现要点

- **文件入口**：`api.file.path(f)` 把 File 存入注册表并返回 `f.name`，`calib.addPaths(names)` 查表取回 File。
- **导出**：Blob + `a.download` 浏览器下载，返回文件名供状态栏显示「已保存」。
- **整文件读入内存**：`file.arrayBuffer()` 一次读完；全量解码所有帧，受 20M 总点数预算约束。
- **缓存防旧**：`index.html` 的 script src / css href 带 `?v=` 内容 hash 查询串，api-shim 转发给 worker URL、worker 转发给 `importScripts('pcd.js')`。**更新脚本时务必一并更新 hash**。

## 许可证

自研代码 MIT（仓库根 `LICENSE`）；three.js MIT（`vendor/LICENSE`）。