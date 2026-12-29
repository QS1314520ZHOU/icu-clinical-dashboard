#!/usr/bin/env node
/**
 * 单服务启动器：Java 后端（回环 8081）+ dashboard（对外唯一端口）。
 * start.sh / start.ps1 只是薄包装，全部逻辑在此一份实现，
 * 保证 Linux/Windows 的 env 解析、校验、隔离、就绪判定口径一致。
 *
 * 启动前强制校验（fail-closed，只报变量名不回显值）：
 * - 模式交叉：DATA_MODE/DEMO_MODE/CLINICAL_SOURCE_MODE 一致；
 * - 必填：角色密码（>=16 位互不相同）；真实模式另必填源库连接、
 *   SPRING_DATA_MONGODB_URI、AUTHORIZED_DEPARTMENT、
 *   CLINICAL_API_TOKEN、CLINICAL_DEPT_CODE、宿主授权两项；
 * - AI 启用则 AI_BASE_URL/AI_MODEL/AI_API_KEY 齐全；
 * - PORT 合法且不与 8081 冲突；HOSTNAME 可配（缺省 0.0.0.0）；
 * - CLINICAL_API_KIND 须 sepsis-java、BASE_URL 须指向本机 8081，
 *   防止单包 dashboard 连到别的服务。
 * 双向 env 隔离：两进程按白名单拿变量，密钥不串进程。
 * 就绪判定：Java 健康接口 HTTP 验身份（200 envelope 或 401/403
 * 鉴权层响应），dashboard /api/health 返回 health 结构才算就绪；
 * 任一进程挂死超时或早死，停掉另一个并报错退出，不假装可用。
 * 停机：先 TERM，10 秒未退强杀。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EnvFileError, modeConsistencyErrors, parseEnvBuffer, splitProcessEnv,
} from "./env-file.mjs";

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(root);

const fail = (msg) => { console.error(msg); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 运行时版本 ----
const [nodeMajor, nodeMinor] = process.versions.node.split(".").map(Number);
if (nodeMajor < 22 || (nodeMajor === 22 && nodeMinor < 24)) {
  fail(`Node 版本过低：v${process.versions.node}，需要 >= 22.24`);
}
const javaVersion = spawnSync("java", ["-version"], { encoding: "utf8" });
if (javaVersion.error) fail("未找到 java，请先安装 JDK 17+");
const javaLine = `${javaVersion.stderr ?? ""}${javaVersion.stdout ?? ""}`
  .split(/\r?\n/)[0] ?? "";
const javaMatch = javaLine.match(/version "(\d+)(?:\.(\d+))?/);
let javaMajor = javaMatch ? Number(javaMatch[1]) : null;
if (javaMajor === 1 && javaMatch[2]) javaMajor = Number(javaMatch[2]);
if (javaMajor === null) fail(`无法识别 Java 版本：${javaLine}`);
if (javaMajor < 17) fail(`Java 版本过低：${javaLine}，需要 JDK 17+`);
if (!existsSync(join(root, "backend.jar"))) fail("缺少 backend.jar，部署包不完整");
if (!existsSync(join(root, "dashboard/server.js"))) {
  fail("缺少 dashboard/server.js，部署包不完整");
}

// ---- .env 解析（UTF-16 fail-closed）与环境合并 ----
let fileEnv = {};
if (existsSync(join(root, ".env"))) {
  try {
    const parsed = parseEnvBuffer(readFileSync(join(root, ".env")), ".env");
    fileEnv = parsed.values;
    for (const warning of parsed.warnings) console.error(warning);
    if (Object.keys(fileEnv).length === 0) {
      console.error("警告：.env 未解析到任何变量，真实部署请复制 env.example 为 .env 后填写");
    }
  } catch (error) {
    if (error instanceof EnvFileError) fail(error.message);
    throw error;
  }
} else {
  console.error("警告：未找到 .env，使用当前环境变量；真实部署请复制 env.example 为 .env 后填写");
}
// 环境变量作底、.env 覆盖；只认白名单变量参与校验与传递
const merged = {};
for (const key of Object.keys(process.env)) {
  if (/^[A-Z][A-Z0-9_]+$/.test(key)) merged[key] = process.env[key];
}
Object.assign(merged, fileEnv);
const { javaEnv, dashboardEnv } = splitProcessEnv(merged, process.env);
const { unknownKeys } = splitProcessEnv(fileEnv, {});
if (unknownKeys.length) {
  console.error(`警告：.env 中以下变量不在单包白名单内，不传递给任一进程：${unknownKeys.join("、")}`);
}

// ---- 启动前校验 ----
const errors = [...modeConsistencyErrors(merged)];
const present = (key) => Boolean(merged[key]?.trim());
const real = (merged.DATA_MODE ?? "").trim().toLowerCase() === "real";
const passwords = ["DOCTOR_PASSWORD", "NURSE_PASSWORD", "QUALITY_PASSWORD"];
for (const key of passwords) {
  if (!present(key)) errors.push(`${key} 未配置（角色密码必填）`);
  else if (merged[key].trim().length < 16) errors.push(`${key} 长度不足 16 位`);
}
const passwordValues = passwords.map((k) => merged[k]?.trim()).filter(Boolean);
if (new Set(passwordValues).size !== passwordValues.length) {
  errors.push("角色密码不得相同（DOCTOR/NURSE/QUALITY 须互不相同）");
}
if (real) {
  for (const key of [
    "SMARTCARE_MONGO_URI", "DATACENTER_MONGO_URI",
    "SPRING_DATA_MONGODB_URI", "AUTHORIZED_DEPARTMENT",
    "CLINICAL_API_TOKEN", "CLINICAL_DEPT_CODE",
    "HOST_ALLOWED_ORIGINS", "HOST_AUTH_VERIFY_URL",
  ]) {
    if (!present(key)) errors.push(`${key} 未配置（真实模式必填）`);
  }
  if (present("CLINICAL_DEPT_CODE")
    && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(merged.CLINICAL_DEPT_CODE.trim())) {
    errors.push("CLINICAL_DEPT_CODE 不是干净科室编码（占位/脏串禁止）");
  }
}
const kind = (merged.CLINICAL_API_KIND ?? "sepsis-java").trim();
if (kind !== "sepsis-java") {
  errors.push("单包部署 CLINICAL_API_KIND 须为 sepsis-java");
}
const baseUrl = (merged.CLINICAL_API_BASE_URL ?? "http://127.0.0.1:8081").trim();
if (!/^http:\/\/(127\.0\.0\.1|localhost):8081\/?$/.test(baseUrl)) {
  errors.push("单包部署 CLINICAL_API_BASE_URL 须指向本机 Java 回环地址 http://127.0.0.1:8081");
}
const aiEnabled = ["true", "1"].includes(
  (merged.AI_ENABLED ?? "").trim().toLowerCase());
if (aiEnabled) {
  for (const key of ["AI_BASE_URL", "AI_MODEL", "AI_API_KEY"]) {
    if (!present(key)) errors.push(`${key} 未配置（AI 已启用时必填）`);
  }
}
const portRaw = (merged.PORT ?? "3000").trim();
const port = /^\d+$/.test(portRaw) ? Number(portRaw) : NaN;
if (!Number.isInteger(port) || port < 1 || port > 65535 || port === 8081) {
  errors.push("PORT 不合法（应为 1-65535 且不能与 Java 回环端口 8081 相同）");
}
const hostname = (fileEnv.HOSTNAME ?? "0.0.0.0").trim() || "0.0.0.0";
if (!/^[A-Za-z0-9._:-]+$/.test(hostname)) {
  errors.push("HOSTNAME 不合法（应为 IP 或主机名）");
}
if (errors.length) {
  console.error("启动前校验未通过，拒绝启动：");
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

// ---- 端口预检 ----
function portInUse(p) {
  return new Promise((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port: p });
    const done = (value) => { socket.destroy(); resolve(value); };
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
    socket.setTimeout(500, () => done(false));
  });
}
if (await portInUse(8081)) fail("端口 8081 已被占用（本服务可能已在运行），启动中止");
if (await portInUse(port)) fail(`端口 ${port} 已被占用（本服务可能已在运行），启动中止`);

// ---- 进程管理 ----
let javaProc = null;
let nodeProc = null;
let shuttingDown = false;

async function stopProcess(proc, name) {
  if (!proc || proc.exitCode !== null || proc.signalCode) return;
  proc.kill("SIGTERM");
  const deadline = Date.now() + 10_000;
  while (proc.exitCode === null && !proc.signalCode && Date.now() < deadline) {
    await sleep(200);
  }
  if (proc.exitCode === null && !proc.signalCode) {
    console.error(`${name} 10 秒内未退出，强制结束`);
    proc.kill("SIGKILL");
  }
}

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  await Promise.all([
    stopProcess(nodeProc, "dashboard"),
    stopProcess(javaProc, "Java 后端"),
  ]);
  process.exit(code);
}
process.on("SIGINT", () => void shutdown(130));
process.on("SIGTERM", () => void shutdown(143));

async function waitReady(name, proc, probe, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (proc.exitCode !== null || proc.signalCode) {
      console.error(`${name} 启动失败（已退出），见上方日志`);
      await shutdown(1);
    }
    if (await probe()) return;
    await sleep(1000);
  }
  console.error(`${name} ${Math.round(timeoutMs / 1000)} 秒内未就绪（可能挂死），启动中止`);
  await shutdown(1);
}

javaProc = spawn("java", [
  "-jar", "backend.jar", "--server.port=8081", "--server.address=127.0.0.1",
], { env: javaEnv, stdio: "inherit" });

await waitReady("Java 后端", javaProc, async () => {
  try {
    const res = await fetch("http://127.0.0.1:8081/api/v1/system/health", {
      redirect: "error",
      signal: AbortSignal.timeout(3000),
      headers: merged.CLINICAL_API_TOKEN?.trim()
        ? { authorization: `Bearer ${merged.CLINICAL_API_TOKEN.trim()}` }
        : undefined,
    });
    if (res.status === 401 || res.status === 403) {
      console.error("警告：Java 健康接口鉴权未通过，请核对 CLINICAL_API_TOKEN");
      return true;
    }
    if (res.status !== 200) return false;
    const body = await res.json().catch(() => null);
    return Boolean(body && (body.code === "OK" || "data" in body));
  } catch {
    return false;
  }
}, 90_000);

dashboardEnv.PORT = String(port);
dashboardEnv.HOSTNAME = hostname;
dashboardEnv.CLINICAL_API_BASE_URL = "http://127.0.0.1:8081";
dashboardEnv.CLINICAL_API_KIND = "sepsis-java";
dashboardEnv.NODE_ENV = "production";
nodeProc = spawn(process.execPath, ["dashboard/server.js"], {
  env: dashboardEnv, stdio: "inherit",
});

await waitReady("dashboard", nodeProc, async () => {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    const body = await res.json().catch(() => null);
    return Boolean(body && body.health);
  } catch {
    return false;
  }
}, 60_000);

console.log(`单服务已启动：dashboard http://${hostname}:${port}（Java 回环 8081 不对外）`);

// 双进程互监：任一退出即停掉另一个并报错
javaProc.once("exit", (code) => {
  if (shuttingDown) return;
  console.error(`Java 后端已退出（状态 ${code ?? "信号"}），停止 dashboard，见上方日志`);
  void shutdown(1);
});
nodeProc.once("exit", (code) => {
  if (shuttingDown) return;
  console.error(`dashboard 已退出（状态 ${code ?? "信号"}），停止 Java 后端`);
  void shutdown(code ?? 1);
});
