# dashboard 单独启动（仅开发/联调，Windows PowerShell）：
# 逻辑在 scripts/start-single.mjs 一份实现，与 start-single.sh 一致。
# 用法：powershell -ExecutionPolicy Bypass -File scripts\start-single.ps1 [-SkipInstall] [-SkipBuild]
param(
    [switch]$SkipInstall,
    [switch]$SkipBuild
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "未找到 node，请先安装 Node >= 22.24"
}
$launcherArgs = @()
if ($SkipInstall) { $launcherArgs += "--skip-install" }
if ($SkipBuild) { $launcherArgs += "--skip-build" }
node scripts/start-single.mjs @launcherArgs
exit $LASTEXITCODE
