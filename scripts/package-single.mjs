#!/usr/bin/env node
/**
 * 单服务部署包组装（Qin 定版：Java 后端 + dashboard 前端一个部署包，
 * 不依赖 quality Python，ICU-05 由 Java 内算）。
 *
 * 前置构建（本脚本只组装，不构建）：
 *   1. Java：cd icu-sepsis-intelligence/backend && mvn -Dfrontend.skip=true package
 *   2. dashboard：npm ci && npm run build（output=standalone）
 * 用法：
 *   node scripts/package-single.mjs --jar <sepsis jar 路径> [--out <输出目录>]
 * 产物：backend.jar + dashboard/ + launcher.mjs/env-file.mjs
 * （启动逻辑一份 Node 实现）+ start.sh/start.ps1 薄包装 +
 * env.example + README-部署.txt + .icu-single-package 版本标记
 * （dashboard 版本/jar 版本与 SHA-256/组装时间）。
 *
 * 防御：jar 做 zip 结构与 MANIFEST 校验（非 Spring Boot jar 拒绝）；
 * 输出/暂存/备份为符号链接一律拒绝；输入 realpath 校验防链接
 * 把仓库外文件带进包；旧包 .env 为符号链接时拒绝保留。
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { inflateRawSync } from "node:zlib";

const fail = (msg) => { console.error(msg); process.exit(1); };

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

const lstatOrNull = (p) => { try { return lstatSync(p); } catch { return null; } };
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const isDir = (p) => existsSync(p) && statSync(p).isDirectory();

// ---- jar 结构校验：zip 中央目录 + MANIFEST 主类 + Spring Boot 布局 ----
function validateJar(path) {
  if (!isFile(path)) fail(`Java jar 不是文件：${path}`);
  const buffer = readFileSync(path);
  if (buffer.length === 0 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    fail(`Java jar 不是有效的 jar/zip 文件：${path}`);
  }
  // 找 End Of Central Directory
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65536); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd === -1) fail("Java jar 缺少 zip 中央目录，文件可能损坏或截断");
  const entries = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const names = new Map();
  for (let n = 0; n < entries; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) {
      fail("Java jar 中央目录损坏，拒绝组装");
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    names.set(name, { method, compressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  const manifestEntry = names.get("META-INF/MANIFEST.MF");
  if (!manifestEntry) fail("Java jar 缺少 META-INF/MANIFEST.MF，不是可执行 jar");
  const local = manifestEntry.localOffset;
  if (buffer.readUInt32LE(local) !== 0x04034b50) fail("Java jar 本地文件头损坏");
  const localNameLen = buffer.readUInt16LE(local + 26);
  const localExtraLen = buffer.readUInt16LE(local + 28);
  const dataStart = local + 30 + localNameLen + localExtraLen;
  const compressed = buffer.subarray(dataStart, dataStart + manifestEntry.compressedSize);
  let manifest;
  try {
    manifest = (manifestEntry.method === 8
      ? inflateRawSync(compressed) : compressed).toString("utf8");
  } catch {
    fail("Java jar MANIFEST 解压失败，文件可能损坏");
  }
  const attr = (key) => {
    const m = manifest.match(new RegExp(`^${key}:\\s*(.+)$`, "m"));
    return m ? m[1].trim() : null;
  };
  const mainClass = attr("Main-Class");
  const startClass = attr("Start-Class");
  if (!mainClass) fail("Java jar MANIFEST 缺少 Main-Class，不是可执行 jar");
  const bootLayout = [...names.keys()].some((n) => n.startsWith("BOOT-INF/"));
  if (!bootLayout && !startClass) {
    fail("Java jar 不是 Spring Boot 可执行包（缺 BOOT-INF/Start-Class），拒绝组装");
  }
  return {
    sha256: createHash("sha256").update(buffer).digest("hex"),
    bytes: buffer.length,
    implementationVersion: attr("Implementation-Version"),
    implementationTitle: attr("Implementation-Title"),
    mainClass, startClass,
  };
}
const jarInfo = validateJar(jarPath);
const jarReal = realpathSync(jarPath);

// ---- 输入校验（含符号链接 realpath） ----
for (const [label, path] of [
  [".next/standalone/server.js", join(root, ".next/standalone/server.js")],
  [".env.example", join(root, ".env.example")],
  ["scripts/single-launcher.mjs", join(root, "scripts/single-launcher.mjs")],
  ["scripts/env-file.mjs", join(root, "scripts/env-file.mjs")],
]) {
  if (!isFile(path)) fail(`缺少 ${label}，无法组装`);
  if (!realpathSync(path).startsWith(root + sep)) {
    fail(`${label} 经符号链接指向仓库外，拒绝组装`);
  }
}
if (!isDir(join(root, ".next/static"))) {
  fail("缺少 dashboard 构建产物 .next/static，先 npm run build");
}
if (existsSync(join(root, "public")) && !isDir(join(root, "public"))) {
  fail("public 不是目录，无法组装");
}
for (const dir of [".next/standalone", ".next/static", "public"]) {
  const path = join(root, dir);
  if (existsSync(path) && !realpathSync(path).startsWith(root + sep)
    && realpathSync(path) !== root) {
    fail(`${dir} 经符号链接指向仓库外，拒绝组装`);
  }
}

// ---- 输出目录防御 ----
const outParentReal = existsSync(dirname(out))
  ? realpathSync(dirname(out)) : dirname(out);
const outReal = join(outParentReal, out.split(sep).pop());
for (const candidate of [out, outReal]) {
  if (
    candidate === sep || candidate === homedir() || root === candidate
    || root.startsWith(candidate + sep) || candidate.startsWith(root + sep)
    || jarReal === candidate || jarReal.startsWith(candidate + sep)
  ) {
    fail(`拒绝使用危险输出目录：${out}`);
  }
}
const MARKER = ".icu-single-package";
const outStat = lstatOrNull(out);
if (outStat?.isSymbolicLink()) {
  fail(`输出路径是符号链接，拒绝跟随替换：${out}（请指向真实目录）`);
}
if (outStat) {
  if (!outStat.isDirectory()) fail(`输出路径已存在且不是目录，拒绝覆盖：${out}`);
  const entries = readdirSync(out);
  const looksLikePackage = entries.includes(MARKER)
    || (entries.includes("backend.jar") && entries.includes("start.sh")
      && entries.includes("dashboard"));
  if (entries.length > 0 && !looksLikePackage) {
    fail(`输出目录非空且不是旧部署包，拒绝清空：${out}（请换空目录或先手动移走其中文件）`);
  }
  const oldEnv = lstatOrNull(join(out, ".env"));
  if (oldEnv?.isSymbolicLink()) {
    fail("旧包 .env 是符号链接，拒绝保留（防把包外密钥带进新包），请改为真实文件");
  }
}
const staging = `${out}.tmp-${process.pid}`;
const backup = `${out}.old-${process.pid}`;
for (const path of [staging, backup]) {
  if (lstatOrNull(path)) {
    fail(`暂存/备份路径已存在（可能有另一组装在跑或为符号链接）：${path}`);
  }
}

// ---- 版本口径 ----
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
let gitCommit = "unknown";
try {
  gitCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"],
    { cwd: root, encoding: "utf8" }).trim() || "unknown";
} catch { /* 无 git 时标 unknown，不编造 */ }
const packagedAt = new Date().toISOString();
const marker = [
  "icu-single-package",
  "format=1",
  `dashboardName=${pkg.name}`,
  `dashboardVersion=${pkg.version}`,
  `dashboardCommit=${gitCommit}`,
  `jarVersion=${jarInfo.implementationVersion ?? "unknown"}`,
  `jarTitle=${jarInfo.implementationTitle ?? "unknown"}`,
  `jarSha256=${jarInfo.sha256}`,
  `jarBytes=${jarInfo.bytes}`,
  `packagedAt=${packagedAt}`,
  "",
].join("\n");

const startSh = `#!/usr/bin/env bash
# 单服务启动：Java 后端（回环 8081）+ dashboard（对外唯一端口）。
# 全部逻辑在 launcher.mjs 一份实现，与 start.ps1 口径一致。
set -euo pipefail
cd "$(dirname "$0")"
command -v node >/dev/null 2>&1 || { echo "未找到 node，请先安装 Node 22.24+" >&2; exit 1; }
exec node launcher.mjs "$@"
`;
const startPs1 = `# 单服务启动：Java 后端（回环 8081）+ dashboard（对外唯一端口）。
# 全部逻辑在 launcher.mjs 一份实现，与 start.sh 口径一致。
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "未找到 node，请先安装 Node 22.24+"
}
node launcher.mjs @args
exit $LASTEXITCODE
`;

try {
  mkdirSync(join(staging, "dashboard"), { recursive: true });
  cpSync(jarReal, join(staging, "backend.jar"));
  cpSync(join(root, ".next/standalone"), join(staging, "dashboard"),
    { recursive: true, dereference: false });
  rmSync(join(staging, "dashboard/.next/static"), { recursive: true, force: true });
  rmSync(join(staging, "dashboard/public"), { recursive: true, force: true });
  for (const name of readdirSync(join(staging, "dashboard"))) {
    if (name === ".env" || name.startsWith(".env.")) {
      rmSync(join(staging, "dashboard", name), { force: true });
    }
  }
  cpSync(join(root, ".next/static"), join(staging, "dashboard/.next/static"),
    { recursive: true });
  if (existsSync(join(root, "public"))) {
    cpSync(join(root, "public"), join(staging, "dashboard/public"),
      { recursive: true });
  }
  cpSync(join(root, ".env.example"), join(staging, "env.example"));
  cpSync(join(root, "scripts/single-launcher.mjs"), join(staging, "launcher.mjs"));
  cpSync(join(root, "scripts/env-file.mjs"), join(staging, "env-file.mjs"));
  writeFileSync(join(staging, "start.sh"), startSh, { mode: 0o755 });
  writeFileSync(join(staging, "start.ps1"), "\uFEFF" + startPs1);
  writeFileSync(join(staging, MARKER), marker);
  writeFileSync(join(staging, "README-部署.txt"), `ICU 临床仪表盘单服务部署包
============================
版本：dashboard ${pkg.version}（${gitCommit}）；Java jar ${jarInfo.implementationVersion ?? "版本未知（MANIFEST 未声明）"}
jar SHA-256：${jarInfo.sha256}
组装时间：${packagedAt}
构成：Java 后端 backend.jar（评估/SOFA/Bundle/ICU-05 内算，直连
SmartCare/DataCenter 只读）+ dashboard 前端（Next.js）。
不依赖 quality Python 服务。浏览器只访问 dashboard 端口（默认 3000），
Java 仅本机回环 8081 被 dashboard 服务端调用，不对外开放。

前置：JDK 17+、Node 22.24+、源库只读账号、宿主授权配置。
配置：复制 env.example 为 .env 填真实值（禁止把 .env 入仓/外发；
.env 须 UTF-8 编码，UTF-16 启动拒绝）。
模式三项必须一致：演示 DATA_MODE=demo + DEMO_MODE=true +
CLINICAL_SOURCE_MODE=demo；真实 DATA_MODE=real + DEMO_MODE=false +
CLINICAL_SOURCE_MODE=smartcare。不一致/必填缺失启动直接报错。
启动：./start.sh（Windows: .\\start.ps1）
端口 8081 或对外端口已被占用时启动直接报错（多为本服务已在运行），
先停旧进程再启动，不要改 Java 回环端口。
验收：GET http://<主机>:3000/api/health 与 /api/datasource，
核对 dashboardVersion 与本文件版本一致；
影子对账签字前禁止正式启用 DATA_MODE=real（见仓库 docs/DEPLOYMENT.md）。
`);
} catch (e) {
  rmSync(staging, { recursive: true, force: true });
  fail(`组装失败（旧包未动）：${e.message}`);
}
if (isFile(join(out, ".env"))) {
  cpSync(join(out, ".env"), join(staging, ".env"));
  console.log("已保留旧包 .env 部署配置");
}
try {
  if (existsSync(out)) renameSync(out, backup);
  renameSync(staging, out);
  rmSync(backup, { recursive: true, force: true });
} catch (e) {
  if (!existsSync(out) && existsSync(backup)) renameSync(backup, out);
  rmSync(staging, { recursive: true, force: true });
  fail(`替换输出目录失败：${e.message}`);
}
console.log(`单服务包已组装：${out}（dashboard ${pkg.version}，jar ${jarInfo.implementationVersion ?? "unknown"}）`);
