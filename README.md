# PCD Web Tool

两个纯静态网页应用：**点云查看** + **外参标定**。无后端、无打包器、无第三方库（three.js 除外，MIT）。

## 在线使用

- 落地页：https://guyuechaocc.github.io/pcd-web-tool/
- 点云查看：https://guyuechaocc.github.io/pcd-web-tool/viewer/
- 外参标定：https://guyuechaocc.github.io/pcd-web-tool/calib/

## 本地运行

必须经 HTTP(S) 访问（Web Worker + ES module 限制），不能双击 `file://` 打开：

```bash
python3 -m http.server 8080
# 浏览器打开 http://127.0.0.1:8080/viewer/
# 或          http://127.0.0.1:8080/calib/
```

每个文件夹**自包含、可独立部署**——只把 `viewer/` 或 `calib/` 单独丢到 GitHub Pages / nginx / 任意静态服务器即可。

## 功能

### viewer/ — PCD 点云查看

拖入 `.pcd`（ascii / binary），静态单帧 + 多帧 10 Hz 回放（暂停/进度条），着色字段切换（含 rgb 真彩）、字段过滤、单击选点 / Z 框选 / 测距 / 点详情（文件原始坐标）、相机导航（WASD / 方向键 / Q/E）、中英切换。

### calib/ — 外参标定

多 PCD 按文件坐标叠加（首文件中心作共享原点）、单击采集点对 / 手动输入、Horn 四元数求解刚体变换（≥3 对）、矩阵 ⇄ xyz/rpy 双向同步（rpy = ZYX 内旋、度）、逐云变换预览、残差表、导出 JSON / TXT（浏览器下载）。上限 8 朵云 / 总点数 20M。

## 技术

原生 HTML/CSS/JS；three.js r185（`vendor/`，MIT）；PCD 解析为零依赖自研实现，跑在 Web Worker 里（大文件不阻塞 UI）。

## 许可证

MIT（见 [LICENSE](LICENSE)）。three.js 为 MIT（见各 `vendor/LICENSE`）。