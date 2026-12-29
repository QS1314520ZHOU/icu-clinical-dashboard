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
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { homedir } from "node:os";

const fail = (msg) => { console.error(msg); process.exit(1); };

// 严格参数解析：未知参数/缺值/重复直接报错，避免笔误时静默用默认输出目录组装
const args = process.argv.slice(2);
const opts = {};
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a !== "--jar" && a !== "--out") fail(`未知参数：${a}（用法：--jar <jar 路径> [--out <输出目录>]）`);
  if (opts[a] !== undefined) fail(`参数重复：${a}`);
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) fail(`参数 ${a} 缺少取值`);
  opts[a] = v;
  i++;
}
const jar = opts["--jar"] ?? process.env.ICU_JAR;
const out = resolve(opts["--out"] ?? "../icu-single-package");
const root = resolve(import.meta.dirname, "..");

if (!jar) fail("缺少 Java jar：--jar <icu-sepsis-intelligence/backend/target/*.jar>");
const jarPath = resolve(jar);
// 输入先全部校验再动输出目录：jar 须为非空 zip 文件（目录/空文件/文本都会在启动时才爆）
if (!existsSync(jarPath) || !statSync(jarPath).isFile()) fail(`Java jar 不是文件：${jarPath}`);
const jarHead = readFileSync(jarPath).subarray(0, 2);
if (statSync(jarPath).size === 0 || jarHead[0] !== 0x50 || jarHead[1] !== 0x4b) {
  fail(`Java jar 不是有效的 jar/zip 文件：${jarPath}`);
}
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const isDir = (p) => existsSync(p) && statSync(p).isDirectory();
if (!isFile(join(root, ".next/standalone/server.js")) || !isDir(join(root, ".next/static"))) {
  fail("缺少 dashboard 构建产物 .next/standalone/server.js 或 .next/static，先 npm run build");
}
if (!isFile(join(root, ".env.example"))) fail("缺少 .env.example，无法组装 env.example");
if (existsSync(join(root, "public")) && !isDir(join(root, "public"))) fail("public 不是目录，无法组装");

// 防误删：输出目录禁止为根目录、家目录、仓库目录/其父/其子目录，
// 且 jar 不能在输出目录内（组装会替换输出目录）
if (
  out === sep || out === homedir() || root === out ||
  root.startsWith(out + sep) || out.startsWith(root + sep) ||
  jarPath === out || jarPath.startsWith(out + sep)
) {
  fail(`拒绝使用危险输出目录：${out}`);
}
// 输出已存在时只允许替换旧部署包：文件、或非空且无包标记的目录一律拒绝，
// 避免 --out 笔误指向资料目录被整目录删掉
const MARKER = ".icu-single-package";
if (existsSync(out) && !lstatSync(out).isSymbolicLink()) {
  if (!statSync(out).isDirectory()) fail(`输出路径已存在且不是目录，拒绝覆盖：${out}`);
  const entries = readdirSync(out);
  const looksLikePackage = entries.includes(MARKER) ||
    (entries.includes("backend.jar") && entries.includes("start.sh") && entries.includes("dashboard"));
  if (entries.length > 0 && !looksLikePackage) {
    fail(`输出目录非空且不是旧部署包，拒绝清空：${out}（请换空目录或先手动移走其中文件）`);
  }
}

// 先组装到同级暂存目录，成功后再与旧包交换：拷贝中途失败（磁盘满等）
// 不会把旧包删成半包
const staging = `${out}.tmp-${process.pid}`;
const backup = `${out}.old-${process.pid}`;
if (existsSync(staging) || existsSync(backup)) fail(`暂存目录已存在（可能有另一组装在跑）：${staging}`);

const startSh = `#!/usr/bin/env bash
# 单服务启动：Java 后端（回环 8081）+ dashboard（对外 3000，唯一端口）
set -euo pipefail
cd "$(dirname "$0")"
command -v java >/dev/null 2>&1 || { echo "未找到 java，请先安装 JDK 17+" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "未找到 node，请先安装 Node 22.24+" >&2; exit 1; }
JAVA_VER_LINE="$(java -version 2>&1 | head -n 1)"
JAVA_MAJOR="$(printf '%s' "$JAVA_VER_LINE" | sed -n 's/.*version "\\([0-9][0-9]*\\).*/\\1/p')"
if [ "$JAVA_MAJOR" = "1" ]; then
  JAVA_MAJOR="$(printf '%s' "$JAVA_VER_LINE" | sed -n 's/.*version "1\\.\\([0-9][0-9]*\\).*/\\1/p')"
fi
case "$JAVA_MAJOR" in ''|*[!0-9]*) echo "无法识别 Java 版本：$JAVA_VER_LINE" >&2; exit 1 ;; esac
[ "$JAVA_MAJOR" -ge 17 ] || { echo "Java 版本过低：$JAVA_VER_LINE，需要 JDK 17+" >&2; exit 1; }
NODE_VER="$(node -p 'process.versions.node')"
NODE_MAJOR="\${NODE_VER%%.*}"; NODE_MINOR="\${NODE_VER#*.}"; NODE_MINOR="\${NODE_MINOR%%.*}"
if [ "$NODE_MAJOR" -lt 22 ] || { [ "$NODE_MAJOR" -eq 22 ] && [ "$NODE_MINOR" -lt 24 ]; }; then
  echo "Node 版本过低：v$NODE_VER，需要 >= 22.24" >&2; exit 1
fi
# .env 逐行解析（不 source 执行，避免密码含 $/空格被展开或执行；
# 与 start.ps1 同口径：去 BOM/export 前缀/首尾空白与成对引号，
# 注释与空行跳过，非法行只报行号不回显内容，避免把密钥打进日志）
if [ -f .env ]; then
  lineno=0; env_count=0
  while IFS= read -r line || [ -n "$line" ]; do
    lineno=$((lineno + 1))
    line="\${line%$'\\r'}"
    if [ "$lineno" -eq 1 ]; then line="\${line#$'\\xef\\xbb\\xbf'}"; fi
    line="\${line#"\${line%%[![:space:]]*}"}"; line="\${line%"\${line##*[![:space:]]}"}"
    case "$line" in ''|'#'*) continue ;; esac
    case "$line" in 'export '*) line="\${line#export }"; line="\${line#"\${line%%[![:space:]]*}"}" ;; esac
    case "$line" in *=*) ;; *) echo "跳过 .env 第 $lineno 行：格式不合法（应为 变量名=值）" >&2; continue ;; esac
    key="\${line%%=*}"; val="\${line#*=}"
    key="\${key#"\${key%%[![:space:]]*}"}"; key="\${key%"\${key##*[![:space:]]}"}"
    val="\${val#"\${val%%[![:space:]]*}"}"; val="\${val%"\${val##*[![:space:]]}"}"
    case "$key" in ''|*[!A-Za-z0-9_]*|[0-9]*)
      echo "跳过 .env 第 $lineno 行：变量名不合法" >&2; continue ;;
    esac
    case "$val" in '"'*) case "$val" in *'"') val="\${val#\\"}"; val="\${val%\\"}" ;; esac ;; esac
    case "$val" in "'"*) case "$val" in *"'") val="\${val#'}"; val="\${val%'}" ;; esac ;; esac
    export "$key=$val"; env_count=$((env_count + 1))
  done < .env
  [ "$env_count" -gt 0 ] || echo "警告：.env 未解析到任何变量，真实部署请复制 env.example 为 .env 后填写" >&2
else
  echo "警告：未找到 .env，使用当前环境变量；真实部署请复制 env.example 为 .env 后填写" >&2
fi
PORT="\${PORT:-3000}"
case "$PORT" in ''|*[!0-9]*) echo "PORT 不合法：$PORT（应为 1-65535 的数字）" >&2; exit 1 ;; esac
if [ "$PORT" -lt 1 ] || [ "$PORT" -gt 65535 ] || [ "$PORT" -eq 8081 ]; then
  echo "PORT 不合法：$PORT（应为 1-65535 且不能与 Java 回环端口 8081 相同）" >&2; exit 1
fi
export PORT
export CLINICAL_API_BASE_URL="\${CLINICAL_API_BASE_URL:-http://127.0.0.1:8081}"
export CLINICAL_API_KIND="\${CLINICAL_API_KIND:-sepsis-java}"
# 启动前预检端口：已被占用（含本服务重复启动）直接报错，
# 不能把占用者误判为 Java 已就绪、让 dashboard 连到别的服务
port_in_use() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
if port_in_use 8081; then echo "端口 8081 已被占用（本服务可能已在运行），启动中止" >&2; exit 1; fi
if port_in_use "$PORT"; then echo "端口 $PORT 已被占用（本服务可能已在运行），启动中止" >&2; exit 1; fi
JAVA_PID=""; NODE_PID=""
cleanup() {
  [ -n "$NODE_PID" ] && kill "$NODE_PID" 2>/dev/null || true
  [ -n "$JAVA_PID" ] && kill "$JAVA_PID" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
( unset MONGODB_URI AI_ENABLED AI_BASE_URL AI_MODEL AI_API_KEY PORT; exec java -jar backend.jar --server.port=8081 --server.address=127.0.0.1 ) &
JAVA_PID=$!
# 等 Java 监听 8081；Java 早死（缺配置等）立即报错退出，不让 dashboard 独自假装可用
for i in $(seq 1 90); do
  kill -0 $JAVA_PID 2>/dev/null || { echo "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" >&2; exit 1; }
  if port_in_use 8081; then break; fi
  [ "$i" -eq 90 ] && { echo "Java 后端 90 秒内未监听 8081，启动中止" >&2; exit 1; }
  sleep 1
done
kill -0 $JAVA_PID 2>/dev/null || { echo "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" >&2; exit 1; }
HOSTNAME=0.0.0.0 node dashboard/server.js &
NODE_PID=$!
# 双进程互监：任一退出即停掉另一个并报错，不留 dashboard 独自假装可用
while kill -0 $JAVA_PID 2>/dev/null && kill -0 $NODE_PID 2>/dev/null; do sleep 1; done
if ! kill -0 $JAVA_PID 2>/dev/null; then
  JAVA_STATUS=0; wait $JAVA_PID 2>/dev/null || JAVA_STATUS=$?
  echo "Java 后端已退出（状态 $JAVA_STATUS），停止 dashboard，见上方日志" >&2
  exit 1
fi
NODE_STATUS=0; wait $NODE_PID 2>/dev/null || NODE_STATUS=$?
echo "dashboard 已退出（状态 $NODE_STATUS），停止 Java 后端"
exit $NODE_STATUS
`;
const startPs1 = `# 单服务启动：Java 后端（回环 8081）+ dashboard（对外 3000，唯一端口）
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Get-Command java -ErrorAction SilentlyContinue)) { Write-Error "未找到 java，请先安装 JDK 17+" }
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error "未找到 node，请先安装 Node 22.24+" }
$javaVerLine = (cmd /c "java -version 2>&1" | Select-Object -First 1)
$javaMajor = $null
if ($javaVerLine -match 'version "(\\d+)(?:\\.(\\d+))?') {
  $javaMajor = [int]$Matches[1]
  if ($javaMajor -eq 1 -and $Matches[2]) { $javaMajor = [int]$Matches[2] }
}
if ($null -eq $javaMajor) { Write-Error "无法识别 Java 版本：$javaVerLine" }
if ($javaMajor -lt 17) { Write-Error "Java 版本过低：$javaVerLine，需要 JDK 17+" }
$nodeVer = (node -p "process.versions.node").Trim()
$nodeParts = $nodeVer.Split(".")
if ([int]$nodeParts[0] -lt 22 -or ([int]$nodeParts[0] -eq 22 -and [int]$nodeParts[1] -lt 24)) {
  Write-Error "Node 版本过低：v$nodeVer，需要 >= 22.24"
}
# .env 逐行解析（与 start.sh 同口径：UTF-8 读入防中文乱码，去 export
# 前缀/首尾空白与成对引号；非法行只报行号不回显内容）
if (Test-Path .env) {
  $lineno = 0; $envCount = 0
  Get-Content .env -Encoding UTF8 | ForEach-Object {
    $lineno++
    $line = $_.Trim()
    if (-not $line -or $line.StartsWith("#")) { return }
    if ($line -match '^(?:export\\s+)?([A-Za-z_][A-Za-z0-9_]*)\\s*=(.*)$') {
      $v = $Matches[2].Trim()
      if ($v.Length -ge 2 -and (($v[0] -eq '"' -and $v[$v.Length-1] -eq '"') -or ($v[0] -eq "'" -and $v[$v.Length-1] -eq "'"))) {
        $v = $v.Substring(1, $v.Length - 2)
      }
      Set-Item "env:$($Matches[1])" $v
      $envCount++
    } else {
      Write-Warning "跳过 .env 第 $lineno 行：格式不合法（应为 变量名=值）"
    }
  }
  if ($envCount -eq 0) { Write-Warning ".env 未解析到任何变量，真实部署请复制 env.example 为 .env 后填写" }
} else {
  Write-Warning "未找到 .env，使用当前环境变量；真实部署请复制 env.example 为 .env 后填写"
}
if (-not $env:PORT) { $env:PORT = "3000" }
$portNum = 0
if (-not [int]::TryParse($env:PORT, [ref]$portNum) -or $portNum -lt 1 -or $portNum -gt 65535 -or $portNum -eq 8081) {
  Write-Error "PORT 不合法：$env:PORT（应为 1-65535 且不能与 Java 回环端口 8081 相同）"
}
if (-not $env:CLINICAL_API_BASE_URL) { $env:CLINICAL_API_BASE_URL = "http://127.0.0.1:8081" }
if (-not $env:CLINICAL_API_KIND) { $env:CLINICAL_API_KIND = "sepsis-java" }
# 启动前预检端口：已被占用（含本服务重复启动）直接报错，
# 不能把占用者误判为 Java 已就绪、让 dashboard 连到别的服务
function Test-PortInUse($p) {
  $tcp = New-Object Net.Sockets.TcpClient
  try {
    $async = $tcp.BeginConnect("127.0.0.1", $p, $null, $null)
    if (-not $async.AsyncWaitHandle.WaitOne(500)) { return $false }
    $tcp.EndConnect($async); return $true
  } catch { return $false } finally { $tcp.Dispose() }
}
if (Test-PortInUse 8081) { Write-Error "端口 8081 已被占用（本服务可能已在运行），启动中止" }
if (Test-PortInUse $portNum) { Write-Error "端口 $portNum 已被占用（本服务可能已在运行），启动中止" }
# dashboard 同名变量（MONGODB_URI/AI_*/PORT）不得串给 Java 业务库/AI 配置
$saved = @{}
foreach ($k in "MONGODB_URI","AI_ENABLED","AI_BASE_URL","AI_MODEL","AI_API_KEY","PORT") {
  $saved[$k] = [Environment]::GetEnvironmentVariable($k)
  [Environment]::SetEnvironmentVariable($k, $null)
}
$java = Start-Process java -ArgumentList "-jar","backend.jar","--server.port=8081","--server.address=127.0.0.1" -PassThru -NoNewWindow
foreach ($k in $saved.Keys) { [Environment]::SetEnvironmentVariable($k, $saved[$k]) }
$node = $null
try {
  # 等 Java 监听 8081；Java 早死立即报错退出，不让 dashboard 独自假装可用
  $ready = $false
  foreach ($i in 1..90) {
    if ($java.HasExited) { Write-Error "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" }
    if (Test-PortInUse 8081) { $ready = $true; break }
    Start-Sleep 1
  }
  if (-not $ready) { Write-Error "Java 后端 90 秒内未监听 8081，启动中止" }
  if ($java.HasExited) { Write-Error "Java 后端启动失败，见上方日志（常见：源库/角色密码未配置）" }
  $env:HOSTNAME = "0.0.0.0"
  $node = Start-Process node -ArgumentList "dashboard/server.js" -PassThru -NoNewWindow
  # 双进程互监：任一退出即停掉另一个并报错，不留 dashboard 独自假装可用
  while (-not $java.HasExited -and -not $node.HasExited) { Start-Sleep 1 }
  if ($java.HasExited) {
    Write-Error "Java 后端已退出（状态 $($java.ExitCode)），停止 dashboard，见上方日志"
  }
  Write-Host "dashboard 已退出（状态 $($node.ExitCode)），停止 Java 后端"
  exit $node.ExitCode
} finally {
  if ($node) { Stop-Process -Id $node.Id -ErrorAction SilentlyContinue }
  Stop-Process -Id $java.Id -ErrorAction SilentlyContinue
}
`;

try {
  mkdirSync(join(staging, "dashboard"), { recursive: true });
  cpSync(jarPath, join(staging, "backend.jar"));
  cpSync(join(root, ".next/standalone"), join(staging, "dashboard"), { recursive: true });
  // standalone 内可能残留上次 start-single 拷贝的 static/public，先删后拷防陈旧合并；
  // .env* 一律不入包，防构建机本地真实值随包外发
  rmSync(join(staging, "dashboard/.next/static"), { recursive: true, force: true });
  rmSync(join(staging, "dashboard/public"), { recursive: true, force: true });
  for (const name of readdirSync(join(staging, "dashboard"))) {
    if (name === ".env" || name.startsWith(".env.")) rmSync(join(staging, "dashboard", name), { force: true });
  }
  cpSync(join(root, ".next/static"), join(staging, "dashboard/.next/static"), { recursive: true });
  if (existsSync(join(root, "public"))) {
    cpSync(join(root, "public"), join(staging, "dashboard/public"), { recursive: true });
  }
  cpSync(join(root, ".env.example"), join(staging, "env.example"));
  writeFileSync(join(staging, "start.sh"), startSh, { mode: 0o755 });
  // start.ps1 带 UTF-8 BOM：Windows PowerShell 5.1 无 BOM 按 ANSI 读，中文会乱码
  writeFileSync(join(staging, "start.ps1"), "\uFEFF" + startPs1);
  writeFileSync(join(staging, MARKER), "icu-single-package\n");
  writeFileSync(join(staging, "README-部署.txt"), `ICU 临床仪表盘单服务部署包
============================
构成：Java 后端 backend.jar（评估/SOFA/Bundle/ICU-05 内算，直连
SmartCare/DataCenter 只读）+ dashboard 前端（Next.js）。
不依赖 quality Python 服务。浏览器只访问 dashboard 端口（默认 3000），
Java 仅本机回环 8081 被 dashboard 服务端调用，不对外开放。

前置：JDK 17+、Node 22.24+、源库只读账号、宿主授权配置。
配置：复制 env.example 为 .env 填真实值（禁止把 .env 入仓/外发）。
启动：./start.sh（Windows: .\\start.ps1）
端口 8081 或 3000 已被占用时启动会直接报错（多为本服务已在运行），
先停旧进程再启动，不要改 Java 回环端口。
验收：GET http://<主机>:3000/api/health 与 /api/datasource，
影子对账签字前禁止正式启用 DATA_MODE=real（见仓库 docs/DEPLOYMENT.md）。
`);
} catch (e) {
  rmSync(staging, { recursive: true, force: true });
  fail(`组装失败（旧包未动）：${e.message}`);
}
// 旧包里的 .env 是部署机真实配置，重组装时保留进新包，不让运维重填
if (isFile(join(out, ".env"))) {
  cpSync(join(out, ".env"), join(staging, ".env"));
  console.log("已保留旧包 .env 部署配置");
}
// 与旧包交换：旧包先改名备份，新包就位后删备份；失败时尽量恢复旧包
try {
  if (existsSync(out)) renameSync(out, backup);
  renameSync(staging, out);
  rmSync(backup, { recursive: true, force: true });
} catch (e) {
  if (!existsSync(out) && existsSync(backup)) renameSync(backup, out);
  rmSync(staging, { recursive: true, force: true });
  fail(`替换输出目录失败：${e.message}`);
}
console.log(`单服务包已组装：${out}`);
