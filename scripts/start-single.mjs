#!/usr/bin/env node
/**
 * dashboard 单独启动（仅开发/联调）：解析 .env.local（不执行、
 * UTF-16 fail-closed、与单包同一解析口径），检查 Node >=22.24，
 * 装依赖、构建 standalone、带静态资源后单进程启动并探活就绪。
 * 生产形态是单包 start.sh/start.ps1（Java + dashboard 两进程）。
 * 用法：node scripts/start-single.mjs [--skip-install] [--skip-build]
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DASHBOARD_ENV_KEYS, EnvFileError, SYSTEM_ENV_KEYS, parseEnvBuffer,
} from "./env-file.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);
const fail = (msg) => { console.error(msg); process.exit(1); };

const args = process.argv.slice(2);
for (const arg of args) {
  if (arg !== "--skip-install" && arg !== "--skip-build") {
    fail(`未知参数：${arg}（支持 --skip-install / --skip-build）`);
  }
}
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 24)) {
  fail(`Node 版本过低：v${process.versions.node}，需要 >= 22.24`);
}
console.log(`Node v${process.versions.node}`);

// .env.local 显式加载：只取 dashboard 白名单变量注入子进程
let fileEnv = {};
if (existsSync(join(root, ".env.local"))) {
  try {
    const parsed = parseEnvBuffer(
      readFileSync(join(root, ".env.local")), ".env.local");
    fileEnv = parsed.values;
    for (const warning of parsed.warnings) console.error(warning);
    console.log(`已加载 .env.local（${Object.keys(fileEnv).length} 个变量）`);
  } catch (error) {
    if (error instanceof EnvFileError) fail(error.message);
    throw error;
  }
} else {
  console.log("提示：未找到 .env.local，将以默认演示模式（DATA_MODE=demo）启动。");
  console.log("      联调真实 Java 后端请复制 .env.example 为 .env.local 后填写。");
}
const childEnv = {};
for (const key of [...SYSTEM_ENV_KEYS, ...DASHBOARD_ENV_KEYS]) {
  if (process.env[key] !== undefined) childEnv[key] = process.env[key];
}
for (const key of DASHBOARD_ENV_KEYS) {
  if (fileEnv[key] !== undefined) childEnv[key] = fileEnv[key];
}
if (!childEnv.DATA_MODE?.trim()) {
  console.log("警告：DATA_MODE 未显式配置，当前为缺省演示模式（部署须显式声明）");
}
const portRaw = (childEnv.PORT ?? "3000").trim();
const port = /^\d+$/.test(portRaw) ? Number(portRaw) : NaN;
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  fail("PORT 不合法（应为 1-65535 的数字）");
}
childEnv.PORT = String(port);
childEnv.HOSTNAME = (fileEnv.HOSTNAME ?? childEnv.HOSTNAME ?? "0.0.0.0").trim()
  || "0.0.0.0";
if (!/^[A-Za-z0-9._:-]+$/.test(childEnv.HOSTNAME)) {
  fail("HOSTNAME 不合法（应为 IP 或主机名）");
}
childEnv.NODE_ENV = "production";

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
function runStep(label, commandArgs) {
  console.log(label);
  const result = spawnSync(npm, commandArgs, {
    stdio: "inherit", env: childEnv, shell: process.platform === "win32",
  });
  if (result.status !== 0) fail(`${label}失败（状态 ${result.status ?? "信号"}）`);
}
if (!args.includes("--skip-install")) runStep("安装依赖（npm ci）", ["ci"]);
else console.log("跳过 npm ci（--skip-install）");
if (!args.includes("--skip-build")) runStep("构建（npm run build）", ["run", "build"]);
else console.log("跳过构建（--skip-build），使用已有 .next 产物");

if (!existsSync(join(root, ".next/standalone/server.js"))) {
  fail("未找到 .next/standalone，请先构建（去掉 --skip-build）");
}
rmSync(join(root, ".next/standalone/.next/static"), { recursive: true, force: true });
rmSync(join(root, ".next/standalone/public"), { recursive: true, force: true });
cpSync(join(root, ".next/static"), join(root, ".next/standalone/.next/static"),
  { recursive: true });
if (existsSync(join(root, "public"))) {
  cpSync(join(root, "public"), join(root, ".next/standalone/public"),
    { recursive: true });
}

console.log(`启动 dashboard 单进程：http://${childEnv.HOSTNAME}:${port}`);
console.log(`健康检查：curl http://127.0.0.1:${port}/api/health`);
const child = spawn(process.execPath, [".next/standalone/server.js"], {
  env: childEnv, stdio: "inherit",
});
let stopping = false;
async function stop(code) {
  if (stopping) return;
  stopping = true;
  if (child.exitCode === null && !child.signalCode) {
    child.kill("SIGTERM");
    const deadline = Date.now() + 10_000;
    while (child.exitCode === null && !child.signalCode && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
    }
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
  }
  process.exit(code);
}
process.on("SIGINT", () => void stop(130));
process.on("SIGTERM", () => void stop(143));
child.once("exit", (code) => {
  if (!stopping) process.exit(code ?? 1);
});
// 就绪探活：60 秒内 /api/health 无 health 结构按挂死处理
const deadline = Date.now() + 60_000;
while (Date.now() < deadline && child.exitCode === null && !stopping) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      redirect: "error", signal: AbortSignal.timeout(3000),
    });
    const body = await res.json().catch(() => null);
    if (body?.health) {
      console.log("dashboard 已就绪");
      break;
    }
  } catch { /* 未就绪继续等 */ }
  await new Promise((r) => setTimeout(r, 1000));
}
if (!stopping && child.exitCode === null && Date.now() >= deadline) {
  console.error("dashboard 60 秒内未就绪（可能挂死），启动中止");
  await stop(1);
}
