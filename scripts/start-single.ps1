# dashboard 单独启动（仅开发/联调用，Windows PowerShell）。
#
# 生产形态是 Java jar + dashboard 单部署包、一个对外
# 端口对外（见 docs/DEPLOYMENT.md），由 Java jar 启动，不用本脚本。
# 本脚本用于本地单独跑 dashboard：检查 Node、装依赖、构建 standalone
# 产物并单进程启动，配合本机 Java 后端（CLINICAL_API_KIND=sepsis-java
# 同源/本机地址）或演示模式联调。
#
# 用法：powershell -ExecutionPolicy Bypass -File scripts\start-single.ps1 [-SkipInstall] [-SkipBuild]
# 端口：PORT 环境变量，默认 3000。
param(
    [switch]$SkipInstall,
    [switch]$SkipBuild
)
$ErrorActionPreference = "Stop"
Set-Location (Join-Path $PSScriptRoot "..")

# Node >= 22（engines 要求 >=22.24）
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "未找到 node，请先安装 Node >= 22.24"
}
$nodeMajor = [int](node -p "process.versions.node.split('.')[0]")
if ($nodeMajor -lt 22) {
    Write-Error "Node 版本过低：$(node -v)，需要 >= 22.24"
}
Write-Host "Node $(node -v)"

if (-not (Test-Path ".env.local")) {
    Write-Host "提示：未找到 .env.local，将以默认演示模式（DATA_MODE=demo）启动。"
    Write-Host "      联调真实 Java 后端请复制 .env.example 为 .env.local 后填写"
    Write-Host "      （DATA_MODE/CLINICAL_API_KIND=sepsis-java/CLINICAL_API_BASE_URL 等）。"
}

if (-not $SkipInstall) {
    npm ci
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host "跳过 npm ci（-SkipInstall）"
}

if (-not $SkipBuild) {
    npm run build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    Write-Host "跳过构建（-SkipBuild），使用已有 .next 产物"
}

# standalone 产物需手动带上静态资源与 public（Next 官方要求）
if (-not (Test-Path ".next/standalone")) {
    Write-Error "未找到 .next/standalone，请先构建（去掉 -SkipBuild）"
}
New-Item -ItemType Directory -Force ".next/standalone/.next" | Out-Null
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue ".next/standalone/.next/static", ".next/standalone/public"
Copy-Item -Recurse -Force ".next/static" ".next/standalone/.next/static"
if (Test-Path "public") {
    Copy-Item -Recurse -Force "public" ".next/standalone/public"
}

if (-not $env:PORT) { $env:PORT = "3000" }
Write-Host "启动 dashboard 单进程：http://localhost:$($env:PORT)"
Write-Host "健康检查：curl http://localhost:$($env:PORT)/api/health"
Write-Host "（生产部署用单包 start 脚本，本脚本仅开发/联调）"
npm run start:single
