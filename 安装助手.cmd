@echo off
setlocal DisableDelayedExpansion
set "VP_SELF=%~f0"
set "VP_SOURCE=%~dp0VideoPocket"
set "VP_TARGET=%~1"
powershell.exe -NoProfile -STA -Command "$s=[IO.File]::ReadAllText($env:VP_SELF); $mark=':VP_'+'POWERSHELL'; & ([ScriptBlock]::Create($s.Substring($s.LastIndexOf($mark)+$mark.Length)))"
set "vpExit=%errorlevel%"
if not defined VP_TARGET pause
exit /b %vpExit%
:VP_POWERSHELL
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
if (!(Test-Path -LiteralPath (Join-Path $env:VP_SOURCE 'manifest.json'))){Write-Host '请先完整解压安装包，再运行安装助手。';exit 1}
if (!$env:VP_TARGET) {
  Write-Host '视频口袋安装助手'
  Write-Host '首次安装选浏览器。已经安装过，选 3 更新。'
  Write-Host '[1] Microsoft Edge   [2] Google Chrome   [3] 更新已安装的插件'
  $default=$null
  try {$prog=(Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice' -Name ProgId -ErrorAction Stop).ProgId
    if($prog -eq 'MSEdgeHTM'){$default='1'}elseif($prog -eq 'ChromeHTML'){$default='2'}
  }catch{}
  if($default){$browserName=if($default -eq '1'){'Edge'}else{'Chrome'}; Write-Host ('直接按回车，使用默认浏览器 '+$browserName+'。')}
  do {$choice=Read-Host '输入 1、2 或 3，然后按回车'; if([string]::IsNullOrEmpty($choice) -and $default){$choice=$default}} until ($choice -in '1','2','3')
  if ($choice -ne '3'){
    if ($choice -eq '1') {$browser='msedge.exe';$manager='edge://extensions/'} else {$browser='chrome.exe';$manager='chrome://extensions/'}
    Write-Host '打开「开发者模式」，点「加载已解压的扩展程序」。选择这个文件夹：'
    Write-Host $env:VP_SOURCE
    try {Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::SetText($env:VP_SOURCE); Write-Host '路径已复制。在选择窗口按 Ctrl+L，粘贴路径，再按回车。'}catch{}
    Write-Host '装好后回到 X，移到视频上，点「下载视频」。其他网页或没有按钮时，刷新网页一次。'
    try {Start-Process $browser $manager} catch {Write-Host ('请自行打开浏览器，在地址栏输入 '+$manager)}
    exit 0
  }
}
Write-Host '选择原来安装的 VideoPocket 文件夹。请先结束视频下载或录制。'
function FileDigest($path) {
  $sha=[Security.Cryptography.SHA256]::Create()
  try {$file=[IO.File]::OpenRead($path); try {return [BitConverter]::ToString($sha.ComputeHash($file))} finally {$file.Dispose()}} finally {$sha.Dispose()}
}
$ErrorActionPreference='Stop'; $stage=$null; $moved=$false; $madeStage=$false;
try { $s=[IO.DirectoryInfo]::new($env:VP_SOURCE); $target=$env:VP_TARGET;
if(!$target){Add-Type -AssemblyName System.Windows.Forms; $dialog=New-Object Windows.Forms.FolderBrowserDialog; $dialog.Description='选择原来安装的 VideoPocket 文件夹'; $dialog.ShowNewFolderButton=$false; try{if($dialog.ShowDialog() -ne 'OK'){Write-Host '已取消，没有更改文件。'; exit 0}; $target=$dialog.SelectedPath}finally{$dialog.Dispose()}};
$d=Get-Item -LiteralPath $target -Force; if(!$d.PSIsContainer -or !$d.Parent){throw '请选择插件文件夹，不要选择盘符。'};
function CheckPath($p){for(;$null -ne $p;$p=$p.Parent){if($p.Attributes -band [IO.FileAttributes]::ReparsePoint){throw '路径包含链接，请选择插件的实际位置。'}}}; CheckPath $s; CheckPath $d;
function Info($folder){$m=Get-Content -LiteralPath (Join-Path $folder.FullName 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json; if($m.name -cne '视频口袋 · 一键保存' -or $m.manifest_version -ne 3 -or $m.background.service_worker -cne 'worker.mjs' -or $m.action.default_popup -cne 'popup.html' -or $m.version -notmatch '^\d+\.\d+\.\d+$'){throw '选中的不是视频口袋插件文件夹。'}; foreach($f in 'worker.mjs','popup.html'){if(![IO.File]::Exists((Join-Path $folder.FullName $f))){throw '插件文件夹不完整。'}}; return [version]$m.version}; $new=Info $s; $old=Info $d;
if($new -eq $old){Write-Host ('当前文件已经是 '+$old+'。如浏览器仍显示旧版，请重新加载插件。'); exit 0}; if($new -lt $old){throw '安装包比当前插件旧，已保留当前版本。'};
$a=$s.FullName.TrimEnd('\')+'\'; $b=$d.FullName.TrimEnd('\')+'\'; if($a.StartsWith($b,[StringComparison]::OrdinalIgnoreCase) -or $b.StartsWith($a,[StringComparison]::OrdinalIgnoreCase)){throw '新旧文件夹不能互相包含，请先将新版解压到单独的文件夹。'};
function CheckTree($dir){foreach($f in $dir.GetFileSystemInfos()){if($f.Attributes -band [IO.FileAttributes]::ReparsePoint){throw '文件夹里有链接，没有更改文件。'}; if($f -is [IO.DirectoryInfo]){if($f.Name -notin 'icons','vendor','_metadata'){throw '文件夹内含其他目录，请选择只放插件文件的目录。'}; CheckTree $f}elseif($f.Extension -notin '.js','.mjs','.json','.css','.html','.png','.txt'){throw '文件夹内含其他文件，已保留原样。'}}}; CheckTree $s; CheckTree $d;
$parent=$d.Parent.FullName; $id=[guid]::NewGuid().ToString('N'); $stage=Join-Path $parent ('VideoPocket-stage-'+$id); $backup=Join-Path $parent ('VideoPocket-backup-'+$old+'-'+$id.Substring(0,8)); if([IO.Directory]::Exists($stage) -or [IO.Directory]::Exists($backup)){throw '临时目录重名，请重试。'};
[void][IO.Directory]::CreateDirectory($stage); $madeStage=$true; foreach($entry in $s.GetFileSystemInfos()){if($entry.Name -ne '_metadata'){Copy-Item -LiteralPath $entry.FullName -Destination $stage -Recurse -Force}}; $prepared=[IO.DirectoryInfo]::new($stage); if((Info $prepared) -ne $new){throw '新版文件未准备好。'};
foreach($f in $s.GetFiles('*',[IO.SearchOption]::AllDirectories)){ $rel=$f.FullName.Substring($a.Length); if($rel.StartsWith('_metadata\')){continue}; if((FileDigest $f.FullName) -ne (FileDigest (Join-Path $stage $rel))){throw '复制校验未通过，保留旧版。'}};
[IO.Directory]::Move($d.FullName,$backup); $moved=$true; [IO.Directory]::Move($stage,$d.FullName); $moved=$false; $stage=$null; Write-Host ('已从 '+$old+' 更新到 '+$new+'。'); Write-Host ('旧版备份：'+$backup); Write-Host '打开视频口袋，点「启用新版」。也可在扩展管理页点「重新加载」。回到 X，移到视频上即可。其他网页或没有按钮时，刷新网页一次。';
}catch{Write-Host ('未完成更新：'+$_.Exception.Message); if($moved){if(![IO.Directory]::Exists($d.FullName)){[IO.Directory]::Move($backup,$d.FullName); Write-Host '已恢复旧版。'}else{Write-Host ('原文件保留在：'+$backup)}}; exit 1}finally{if($madeStage -and $stage -and [IO.Directory]::Exists($stage) -and ([IO.Path]::GetDirectoryName($stage) -eq $parent) -and ([IO.Path]::GetFileName($stage) -eq ('VideoPocket-stage-'+$id))){CheckPath ([IO.DirectoryInfo]::new($stage)); CheckTree ([IO.DirectoryInfo]::new($stage)); [IO.Directory]::Delete($stage,$true)}}
