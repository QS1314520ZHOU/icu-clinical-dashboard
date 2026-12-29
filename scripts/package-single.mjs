#!/usr/bin/env node
/**
 * 单服务部署包组装（Qin 定版：Java 后端 + dashboard 前端一个部署包，
 * 不依赖 quality Python，ICU-05 由 Java 内算）。
 *
 * 前置构建（本脚本只组装，不构建）：
 *   1. Java：cd icu-sepsis-intelligence/backend && mvn -Dfrontend.skip=true package
 *      （Angular 工作台仍随 jar；dashboard 为本包前端入口）
 *   2. dashboard：npm ci && npm run build（output=standalone）
 * 用法：
 *   node scripts/package-single.mjs --jar <sepsis jar 路径> [--out <输出目录>]
 * 产物结构：
 *   icu-single-package/
 *     backend.jar          Java 后端（内网端口 8081，不对外）
 *     dashboard/           Next standalone（对外唯一端口 3000）
 *     start.sh / start.ps1 一条命令启动两进程，浏览器只访问 3000
 *     env.example          环境变量清单（真实值部署时注入，禁止入包）
 *     README-部署.txt
 * 说明：dashboard 是 Next.js 服务端应用（API 路由/宿主授权/AI 在服务端），
 * 无法静态化塞进 jar；单包单对外端口，Java 仅本机回环被 dashboard 调用。
 */
import { cpSync, existsSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";

const args = process.argv.slice(2);
const argOf = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const jar = argOf("--jar") ?? process.env.ICU_JAR;
const out = resolve(argOf("--out") ?? "../icu-single-package");
const root = resolve(import.meta.dirname, "..");

if (!jar || !existsSync(jar)) {
  console.error("缺少 Java jar：--jar <icu-sepsis-intelligence/backend/target/*.jar>");
  process.exit(1);
}
for (const p of [".next/standalone/server.js", ".next/static"]) {
  if (!existsSync(join(root, p))) {
    console.error(`缺少 dashboard 构建产物 ${p}，先 npm run build`);
    process.exit(1);
  }
}

// 防误删：输出目录禁止为根目录、家目录、仓库目录/其父/其子目录，
// 且 jar 不能在输出目录内（组装前会先删输出目录）
const jarPath = resolve(jar);
if (
  out === sep || out === homedir() || root === out ||
  root.startsWith(out + sep) || out.startsWith(root + sep) ||
  jarPath === out || jarPath.startsWith(out + sep)
) {
  console.error(`拒绝使用危险输出目录：${out}`);
  process.exit(1);
}
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, "dashboard"), { recursive: true });
cpSync(jarPath, join(out, "backend.jar"));
cpSync(join(root, ".next/standalone"), join(out, "dashboard"), { recursive: true });
// standalone 内可能残留上次 start-single 拷贝的 static/public，先删后拷防陈旧合并
rmSync(join(out, "dashboard/.next/static"), { recursive: true, force: true });
rmSync(join(out, "dashboard/public"), { recursive: true, force: true });
cpSync(join(root, ".next/static"), join(out, "dashboard/.next/static"), { recursive: true });
if (existsSync(join(root, "public"))) {
  cpSync(join(root, "public"), join(out, "dashboard/public"), { recursive: true });
}
cpSync(join(root, ".env.example"), join(out, "env.example"));

const startSh = `#!/usr/bin/env bash
# 单服务启动：Java 后端（回环 8081）+ dashboard（对外 3000，唯一端口）
set -euo pipefail
cd "$(dirname "$0")"
command -v java >/dev/null 2>&1 || { echo "未找到 java，请先安装 JDK 17+" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "未找到 node，请先安装 Node 22+" >&2; exit 1; }
# .env 逐行解析（不 source 执行，避免密码含 $/空格被展开或执行；
# 与 start.ps1 同口径：去 export 前缀、去首尾引号）
if [ -f .env ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    line="\${line%$'\\r'}"
    case "$line" in ''|'#'*) continue ;; esac
    line="\${line#export }"
    case "$line" in *=*) ;; *) continue ;; esac
    key="\${line%%=*}"; val="\${line#*=}"
    key="$(printf '%s' "$key" | tr -d ' \\t')"
    val="\${val#\\"}"; val="\${val%\\"}"; val="\${val#'}"; val="\${val%'}"
    [ -n "$key" ] && export "$key=$val"
  done < .env
fi
export CLINICAL_API_BASE_URL="\${CLINICAL_API_BASE_URL:-http://127.0.0.1:8081}"
export CLINICAL_API_KIND="\${CLINICAL_API_KIND:-sepsis-java}"
( unset MONGODB_URI AI_ENABLED AI_BASE_URL AI_MODEL AI_API_KEY PORT; exec java -jar backend.jar --server.port=8081 --server.address=127.0.0.1 ) &
JAVA_PID=$!
trap 'kill $JAVA_PID 2>/dev/null || true' EXIT
# 等 Java 监听 8081；Java 早死（缺配置等）立即报错退出，不让 dashboard 独自假装可用
for i in $(seq 1 90); do
  kill -0 $JAVA_PID 2>/dev/null || { echo "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" >&2; exit 1; }
  if (exec 3<>/dev/tcp/127.0.0.1/8081) 2>/dev/null; then exec 3>&- 3<&-; break; fi
  [ "$i" -eq 90 ] && { echo "Java 后端 90 秒内未监听 8081，启动中止" >&2; exit 1; }
  sleep 1
done
PORT="\${PORT:-3000}" HOSTNAME=0.0.0.0 node dashboard/server.js
`;
const startPs1 = `# 单服务启动：Java 后端（回环 8081）+ dashboard（对外 3000，唯一端口）
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Get-Command java -ErrorAction SilentlyContinue)) { Write-Error "未找到 java，请先安装 JDK 17+" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error "未找到 node，请先安装 Node 22+" }
# .env 逐行解析（与 start.sh 同口径：去 export 前缀、去首尾引号）
if (Test-Path .env) {
  Get-Content .env | ForEach-Object {
    if ($_ -match '^\\s*(?:export\\s+)?([^#=]+)=(.*)$') {
      $v = $Matches[2].Trim() -replace '^"|"$' -replace "^'|'$"
      Set-Item "env:$($Matches[1].Trim())" $v
    }
  }
}
if (-not $env:CLINICAL_API_BASE_URL) { $env:CLINICAL_API_BASE_URL = "http://127.0.0.1:8081" }
if (-not $env:CLINICAL_API_KIND) { $env:CLINICAL_API_KIND = "sepsis-java" }
# dashboard 同名变量（MONGODB_URI/AI_*/PORT）不得串给 Java 业务库/AI 配置
$saved = @{}
foreach ($k in "MONGODB_URI","AI_ENABLED","AI_BASE_URL","AI_MODEL","AI_API_KEY","PORT") {
  $saved[$k] = [Environment]::GetEnvironmentVariable($k)
  [Environment]::SetEnvironmentVariable($k, $null)
}
$java = Start-Process java -ArgumentList "-jar","backend.jar","--server.port=8081","--server.address=127.0.0.1" -PassThru -NoNewWindow
foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
try {
  # 等 Java 监听 8081；Java 早死立即报错退出，不让 dashboard 独自假装可用
  $ready = $false
  foreach ($i in 1..90) {
    if ($java.HasExited) { Write-Error "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" }
    $tcp = New-Object Net.Sockets.TcpClient
    try { $tcp.Connect("127.0.0.1", 8081); $ready = $true } catch {} finally { $tcp.Dispose() }
    if ($ready) { break }
    Start-Sleep 1
  }
  if (-not $ready) { Write-Error "Java 后端 90 秒内未监听 8081，启动中止" }
  if (-not $env:PORT) { $env:PORT = "3000" }
  $env:HOSTNAME = "0.0.0.0"
  node dashboard/server.js
} finally { Stop-Process -Id $java.Id -ErrorAction SilentlyContinue }
`;
writeFileSync(join(out, "start.sh"), startSh, { mode: 0o755 });
writeFileSync(join(out, "start.ps1"), startPs1);
writeFileSync(join(out, "README-部署.txt"), `ICU 临床仪表盘单服务部署包
============================
构成：Java 后端 backend.jar（评估/SOFA/Bundle/ICU-05 内算，直连
SmartCare/DataCenter 只读）+ dashboard 前端（Next.js）。
不依赖 quality Python 服务。浏览器只访问 dashboard 端口（默认 3000），
Java 仅本机回环 8081 被 dashboard 服务端调用，不对外开放。

前置：JDK 17+、Node 22+、源库只读账号、宿主授权配置。
配置：复制 env.example 为 .env 填真实值（禁止把 .env 入仓/外发）。
启动：./start.sh（Windows: .\\start.ps1）
验收：GET http://<主机>:3000/api/health 与 /api/datasource，
影子对账签字前禁止正式启用 DATA_MODE=real（见仓库 docs/DEPLOYMENT.md）。
`);
console.log(`单服务包已组装：${out}`);
