@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
title 视频口袋安装助手
pushd "%~dp0"
if not exist "VideoPocket\manifest.json" goto missing

echo.
echo   视频口袋
echo.
echo   请先把整个安装包解压到准备长期保留的文件夹。
echo   如果已经解压，选择平时看视频的浏览器即可。
echo.
echo     [1] Microsoft Edge
echo     [2] Google Chrome
echo.
choice /c 12 /n /m "  输入 1 或 2 打开扩展管理页："
if errorlevel 2 goto chrome
set "vpBrowser=msedge.exe"
set "vpManager=edge://extensions/"
goto open

:chrome
set "vpBrowser=chrome.exe"
set "vpManager=chrome://extensions/"

:open
echo.
echo   1. 在扩展管理页打开「开发人员模式」。
echo   2. 点「加载解压缩的扩展」或「加载已解压的扩展程序」。
echo   3. 在文件夹选择窗口按 Ctrl+L、Ctrl+V、Enter，点「选择文件夹」。
echo.
echo   需要选的文件夹是：
echo   "%~dp0VideoPocket"
powershell.exe -NoProfile -NonInteractive -Command "Set-Clipboard -Value (Get-Item -LiteralPath '.\VideoPocket').FullName" >nul 2>&1
if errorlevel 1 (
  echo   剪贴板暂时不可用，请手动选择上面的文件夹。
) else (
  echo   文件夹路径已复制，可以直接粘贴。
)
echo.
echo   装好后刷新视频网页，把鼠标移到视频上，点「下载视频」。
echo   也可点工具栏里的「视频口袋」或按 Alt+Shift+V。
echo.
start "" "%vpBrowser%" "%vpManager%"
if errorlevel 1 echo   请自行打开浏览器，在地址栏输入 %vpManager%
goto end

:missing
echo   请先解压整个安装包，再双击这个助手。
echo   安装助手和 VideoPocket 文件夹需要放在同一层。

:end
echo.
pause
popd
