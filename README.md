# 视频口袋

在 Chrome 或 Edge 里直接保存网页视频。

**[下载本分支的 Windows 安装包 1.173.1](packages/VideoPocket-1.173.1.zip?raw=1)** · [GitHub 正式发布版](https://github.com/XiaoLiZiREAL/VideoPocket/releases/latest/download/VideoPocket.zip) · [全部发布记录](https://github.com/XiaoLiZiREAL/VideoPocket/releases)

1. 在 Chrome 或 Edge 中下载安装包，右键 ZIP，选择「全部解压」。
2. 双击「安装助手.cmd」。按提示选择浏览器。
3. 开启「开发者模式」，点击「加载已解压的扩展程序」。助手会复制文件夹路径。在选择窗口按 Ctrl+L、Ctrl+V、回车，再点「选择文件夹」。保留这个文件夹。

在 X 上，把鼠标移到想保存的视频或封面上，点「下载视频」。其他网页或没有出现按钮时，刷新网页一次。[查看使用说明](使用说明.txt)。也可以在插件面板粘贴支持的视频链接，再按 Enter。支持情况随网站和版本而异。

只保存你有权下载的内容。受播放保护的视频请使用平台提供的离线功能。

### 1.173 系列更新

- 在 X 混合图文帖中，只要目标视频的编号能核实，相邻照片缺少链接也可以下载。原帖和直接引用帖各有视频时，可按不同封面选择。
- 在 X 播放器里找不到匹配的原片时，可以重试。浏览器允许单独录制该视频时，画面上会多一个录制按钮。可回到开头的播放器会提供「从头录制」，其他播放器从当前进度录制。录制需要保持视频播放。
- 面板可以展开本页的等待队列，按标题取消指定视频。打开浏览器起始页时，也能直接进入粘贴链接的输入框。
- 支持更多未加密 HLS 视频，包括用 `EXT-X-DEFINE` 定义地址变量、在子清单里通过 `IMPORT` 引入变量的情况。

开发者可用 Node.js 22+ 执行 `node --test tests/*.test.mjs`。本地 Edge 冒烟测试见 `qa/popup-smoke.cjs`，需要 Playwright 和指向 Edge 可执行文件的 `EDGE_PATH`。

每个版本标签对应原始安装包中的源码快照。历史提交为归档导入时间。安装包的 SHA-256 列在 [校验清单](SHA256SUMS)。
