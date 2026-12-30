/**
 * .env 文件解析（单包启动器与开发 start-single 共用，sh/ps1 不再
 * 各写一套，口径天然一致）：
 * - 只解析不执行：值含 $/空格/引号不展开、不执行；
 * - UTF-16（BOM FF FE / FE FF 或含 NUL）fail-closed：报错要求
 *   另存为 UTF-8，不猜编码把密钥解析成乱码；
 * - 行内注释：未加引号值以「空格+#」起为注释；引号值闭合后
 *   可跟注释，引号内 # 保留（如密码含 #）；
 * - 引号只剥一层成对引号，内层引号保留；未闭合引号整行跳过并
 *   警告行号（不回显内容）；
 * - 非法行只报行号不回显内容，避免密钥进日志。
 */

export class EnvFileError extends Error {}

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function parseEnvBuffer(buffer, sourceName = ".env") {
  if (buffer.length >= 2
    && ((buffer[0] === 0xff && buffer[1] === 0xfe)
      || (buffer[0] === 0xfe && buffer[1] === 0xff))) {
    throw new EnvFileError(
      `${sourceName} 是 UTF-16 编码，拒绝解析：请另存为 UTF-8 后重试`);
  }
  if (buffer.includes(0)) {
    throw new EnvFileError(
      `${sourceName} 含 NUL 字节（疑似 UTF-16），拒绝解析：请另存为 UTF-8 后重试`);
  }
  return parseEnvText(buffer.toString("utf8"), sourceName);
}

export function parseEnvText(text, sourceName = ".env") {
  const values = {};
  const warnings = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/);
  lines.forEach((rawLine, index) => {
    const lineno = index + 1;
    let line = rawLine.trim();
    if (!line || line.startsWith("#")) return;
    if (line.startsWith("export ")) line = line.slice(7).trimStart();
    const eq = line.indexOf("=");
    if (eq <= 0) {
      warnings.push(`跳过 ${sourceName} 第 ${lineno} 行：格式不合法（应为 变量名=值）`);
      return;
    }
    const key = line.slice(0, eq).trim();
    if (!KEY_PATTERN.test(key)) {
      warnings.push(`跳过 ${sourceName} 第 ${lineno} 行：变量名不合法`);
      return;
    }
    let value = line.slice(eq + 1).trim();
    const quote = value[0];
    if (quote === '"' || quote === "'") {
      const close = value.indexOf(quote, 1);
      if (close === -1) {
        warnings.push(`跳过 ${sourceName} 第 ${lineno} 行：引号未闭合`);
        return;
      }
      const rest = value.slice(close + 1).trim();
      if (rest && !rest.startsWith("#")) {
        warnings.push(`跳过 ${sourceName} 第 ${lineno} 行：引号后有非法内容`);
        return;
      }
      value = value.slice(1, close);
    } else {
      const commentAt = value.search(/\s#/);
      if (commentAt !== -1) value = value.slice(0, commentAt).trimEnd();
      if (value.startsWith("#")) value = "";
    }
    values[key] = value;
  });
  return { values, warnings };
}

/**
 * 模式交叉校验（H1）：DATA_MODE / DEMO_MODE / CLINICAL_SOURCE_MODE
 * 必须同为演示或同为真实。返回错误文案数组（空=一致）。
 */
export function modeConsistencyErrors(env) {
  const errors = [];
  const dataMode = (env.DATA_MODE ?? "").trim().toLowerCase();
  const demoMode = (env.DEMO_MODE ?? "").trim().toLowerCase();
  const sourceMode = (env.CLINICAL_SOURCE_MODE ?? "").trim().toLowerCase();
  if (!dataMode) {
    errors.push("DATA_MODE 未配置：部署须显式声明 demo 或 real，缺省不算部署声明");
  } else if (dataMode !== "demo" && dataMode !== "real") {
    errors.push("DATA_MODE 只能是 demo 或 real");
  }
  if (demoMode && demoMode !== "true" && demoMode !== "false") {
    errors.push("DEMO_MODE 只能是 true 或 false");
  }
  if (sourceMode && sourceMode !== "demo" && sourceMode !== "smartcare") {
    errors.push("CLINICAL_SOURCE_MODE 只能是 demo 或 smartcare");
  }
  if (dataMode === "demo") {
    if (demoMode !== "true") {
      errors.push("DATA_MODE=demo 须同时 DEMO_MODE=true（禁止演示前端配真实源）");
    }
    if (sourceMode !== "demo") {
      errors.push("DATA_MODE=demo 须同时 CLINICAL_SOURCE_MODE=demo（禁止演示前端配真实源）");
    }
  }
  if (dataMode === "real") {
    if (demoMode !== "false") {
      errors.push("DATA_MODE=real 须同时 DEMO_MODE=false（禁止真实前端配演示源）");
    }
    if (sourceMode !== "smartcare") {
      errors.push("DATA_MODE=real 须同时 CLINICAL_SOURCE_MODE=smartcare（禁止真实前端配演示源）");
    }
  }
  return errors;
}

export const JAVA_ENV_KEYS = [
  "DOCTOR_PASSWORD", "NURSE_PASSWORD", "QUALITY_PASSWORD",
  "SMARTCARE_MONGO_URI", "SMARTCARE_MONGO_USERNAME",
  "SMARTCARE_MONGO_PASSWORD", "SMARTCARE_MONGO_AUTH_SOURCE",
  "DATACENTER_MONGO_URI", "DATACENTER_MONGO_USERNAME",
  "DATACENTER_MONGO_PASSWORD", "DATACENTER_MONGO_AUTH_SOURCE",
  "SPRING_DATA_MONGODB_URI", "AUTHORIZED_DEPARTMENT",
  "DEMO_MODE", "CLINICAL_SOURCE_MODE",
  // 源库只读账号启动校验开关（默认 true 校验；false 显式放行
  // 带写权限账号，Java 启动打警告）与免密放行开关。
  "SOURCE_REQUIRE_READ_ONLY_ACCOUNT", "SOURCE_ALLOW_NO_AUTH",
];

export const DASHBOARD_ENV_KEYS = [
  "DATA_MODE", "CLINICAL_API_KIND", "CLINICAL_API_BASE_URL",
  "CLINICAL_API_TOKEN", "CLINICAL_API_TIMEOUT_MS", "CLINICAL_DEPT_CODE",
  "HOST_ALLOWED_ORIGINS", "HOST_AUTH_VERIFY_URL", "HOST_AUTH_VERIFY_TOKEN",
  "HOST_AUTH_VERIFY_TIMEOUT_MS",
  "AI_ENABLED", "AI_BASE_URL", "AI_MODEL", "AI_API_KEY", "AI_TIMEOUT_MS",
  "AI_ALLOW_EXTERNAL_ENDPOINT", "AI_DEMO_PROVIDER",
  "AGENT_API_BASE_URL", "AGENT_API_TOKEN", "AGENT_TIMEOUT_MS",
  "MONGODB_URI", "MONGODB_DB", "MONGODB_DEMO_DB", "MONGODB_REAL_DB",
  "MONGODB_TIMEOUT_MS", "ALERT_STORE_PATH", "DASHBOARD_MUTATION_TOKEN",
  "QUALITY_API_BASE_URL", "QUALITY_API_TOKEN", "QUALITY_PERIOD",
  "QUALITY_ICU_UNIT", "QUALITY_API_TIMEOUT_MS", "QUALITY_DAYS",
  "PORT", "HOSTNAME",
];

/** 两进程共同的系统基础变量（非业务配置） */
export const SYSTEM_ENV_KEYS = [
  "PATH", "HOME", "USERPROFILE", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP",
  "LANG", "LC_ALL", "TZ", "JAVA_HOME", "ComSpec", "PATHEXT",
];

/**
 * 双向 env 隔离（M2）：按白名单组装子进程环境。Java 只拿 Java
 * 变量、dashboard 只拿 dashboard 变量，密钥不串进程；未知变量
 * 一律不传递并返回名单供启动日志警告（只报名字不报值）。
 */
export function splitProcessEnv(merged, ambient = {}) {
  const pick = (keys) => {
    const out = {};
    for (const key of SYSTEM_ENV_KEYS) {
      if (ambient[key] !== undefined) out[key] = ambient[key];
    }
    for (const key of keys) {
      if (merged[key] !== undefined) out[key] = merged[key];
    }
    return out;
  };
  const known = new Set([...JAVA_ENV_KEYS, ...DASHBOARD_ENV_KEYS, ...SYSTEM_ENV_KEYS]);
  const unknownKeys = Object.keys(merged).filter((k) => !known.has(k));
  return {
    javaEnv: pick(JAVA_ENV_KEYS),
    dashboardEnv: pick(DASHBOARD_ENV_KEYS),
    unknownKeys,
  };
}
