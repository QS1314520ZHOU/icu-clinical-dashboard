/**
 * 数据源模式与状态：演示与真实严格隔离。
 * DATA_MODE=demo（默认）读模拟种子；DATA_MODE=real 只走真实适配器，
 * 未配置或连接失败时明确不可用，禁止回退种子数据、禁止混用。
 */

export type DataMode = "demo" | "real";

export interface DatabaseStatus {
  type: "mongodb";
  configured: boolean;
  /** null=未探测（顶栏同步状态）；true/false=已实际 ping */
  connected: boolean | null;
  /** 当前模式数据库名（可显示；永不包含连接串） */
  database: string | null;
  persistence: "mongodb" | "local-file" | "unconfigured";
  label: string;
  detail: string;
  checkedAt: string;
}

export interface DatasourceStatus {
  mode: DataMode | "invalid";
  /** demo=演示模拟；connected=真实已连接；unconfigured=真实未配置；unavailable=真实不可用 */
  state: "demo" | "connected" | "unconfigured" | "unavailable" | "invalid";
  label: string;
  detail: string;
  /** 是否配置了后端地址（不回显地址与密钥） */
  backendConfigured: boolean;
  /** DATA_MODE 未显式配置时的警告（缺省 demo 不是部署声明） */
  warning?: string;
  checkedAt: string;
  database?: DatabaseStatus;
}

export function dataMode(): DataMode | "invalid" {
  const raw = (process.env.DATA_MODE ?? "demo").trim().toLowerCase();
  if (raw === "demo" || raw === "real") return raw;
  return "invalid";
}

/** DATA_MODE 是否显式配置：缺省按 demo 是开发便利，部署必须显式声明，
 * 状态层据此警告，避免真实部署漏配时静默跑演示数据。 */
export function dataModeExplicit(env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(env.DATA_MODE?.trim());
}

export interface ModeConsistency {
  consistent: boolean;
  /** 不一致/未声明原因（只含变量名与取值口径，不含密钥） */
  detail: string;
}

/**
 * 模式交叉校验（H1）：DATA_MODE（dashboard）与 DEMO_MODE /
 * CLINICAL_SOURCE_MODE（Java）必须同为演示或同为真实，禁止
 * dashboard 演示配 Java 真实源、或 dashboard 真实配 Java 演示源。
 * Java 变量未注入 dashboard 进程时（单包双向 env 隔离后）只校验
 * 已可见项；单包启动脚本在隔离前做完整强制校验并拒绝启动。
 */
export function modeConsistency(
  env: Record<string, string | undefined> = process.env,
): ModeConsistency {
  const rawMode = (env.DATA_MODE ?? "demo").trim().toLowerCase();
  if (rawMode !== "demo" && rawMode !== "real") {
    return { consistent: false, detail: "DATA_MODE 只能是 demo 或 real" };
  }
  const demoMode = env.DEMO_MODE?.trim().toLowerCase();
  const sourceMode = env.CLINICAL_SOURCE_MODE?.trim().toLowerCase();
  if (demoMode !== undefined && demoMode !== "" && demoMode !== "true" && demoMode !== "false") {
    return { consistent: false, detail: "DEMO_MODE 只能是 true 或 false" };
  }
  if (sourceMode !== undefined && sourceMode !== "" && sourceMode !== "demo" && sourceMode !== "smartcare") {
    return { consistent: false, detail: "CLINICAL_SOURCE_MODE 只能是 demo 或 smartcare" };
  }
  if (rawMode === "demo") {
    if (demoMode === "false" || sourceMode === "smartcare") {
      return {
        consistent: false,
        detail: "DATA_MODE=demo 须同时 DEMO_MODE=true 且 CLINICAL_SOURCE_MODE=demo，禁止演示前端配真实源",
      };
    }
  } else if (demoMode === "true" || sourceMode === "demo") {
    return {
      consistent: false,
      detail: "DATA_MODE=real 须同时 DEMO_MODE=false 且 CLINICAL_SOURCE_MODE=smartcare，禁止真实前端配演示源",
    };
  }
  return { consistent: true, detail: "模式一致" };
}

export function backendBaseUrl(): string | null {
  const raw = process.env.CLINICAL_API_BASE_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  } catch { return null; }
  return raw.replace(/\/+$/, "");
}

/** 已配置但地址非法（与未配置区分，供状态展示） */
export function backendBaseUrlInvalid(): boolean {
  const raw = process.env.CLINICAL_API_BASE_URL?.trim();
  return Boolean(raw) && backendBaseUrl() === null;
}

export function datasourceStatus(
  probe?: { ok: boolean; detail?: string },
): DatasourceStatus {
  const mode = dataMode();
  const checkedAt = new Date().toISOString();
  if (mode === "invalid") {
    return {
      mode, state: "invalid", label: "数据源配置错误",
      detail: "DATA_MODE 只能是 demo 或 real",
      backendConfigured: backendBaseUrl() !== null, checkedAt,
    };
  }
  if (mode === "demo") {
    const explicit = dataModeExplicit();
    return {
      mode, state: "demo", label: "演示数据",
      detail: explicit
        ? "模拟种子数据，非真实患者数据"
        : "DATA_MODE 未配置，缺省按演示模式运行；部署须显式设置 DATA_MODE，勿把缺省演示当真实部署",
      backendConfigured: backendBaseUrl() !== null,
      ...(explicit ? {} : { warning: "DATA_MODE 未显式配置，当前为缺省演示模式" }),
      checkedAt,
    };
  }
  if (!backendBaseUrl()) {
    return {
      mode, state: "unconfigured",
      label: backendBaseUrlInvalid() ? "真实后端地址配置错误" : "真实数据未配置",
      detail: backendBaseUrlInvalid()
        ? "CLINICAL_API_BASE_URL 不是合法 http(s) 地址，不回退演示数据"
        : "DATA_MODE=real 但未配置 CLINICAL_API_BASE_URL，不回退演示数据",
      backendConfigured: false, checkedAt,
    };
  }
  if (probe && !probe.ok) {
    return {
      mode, state: "unavailable", label: "真实数据不可用",
      detail: probe.detail ?? "后端连接失败，不回退演示数据",
      backendConfigured: true, checkedAt,
    };
  }
  if (!probe) {
    // 未探活不得声称已连接
    return {
      mode, state: "unavailable", label: "真实数据待探活",
      detail: "已配置真实后端，尚未探活验证连接",
      backendConfigured: true, checkedAt,
    };
  }
  return {
    mode, state: "connected", label: "真实数据",
    detail: probe.detail ?? "真实后端探活成功",
    backendConfigured: true, checkedAt,
  };
}

/** 超时配置校验：非法值回退默认并可被状态层发现，禁止 NaN 立即 abort */
export function timeoutEnvMs(name: string, fallback = 8000): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 10 && value <= 120_000
    ? value : fallback;
}

export const CLINICAL_API_KINDS = ["clinical", "sepsis-java", "patient-card"] as const;
export type ClinicalApiKind = (typeof CLINICAL_API_KINDS)[number];

/** 未知 kind 明确配置错误，禁止静默落入 clinical 打错接口 */
export function clinicalApiKind(): ClinicalApiKind {
  const raw = (process.env.CLINICAL_API_KIND ?? "clinical").trim();
  if ((CLINICAL_API_KINDS as readonly string[]).includes(raw)) {
    return raw as ClinicalApiKind;
  }
  throw new DatasourceUnavailableError({
    mode: "real", state: "invalid", label: "数据源配置错误",
    detail: `CLINICAL_API_KIND 只能是 ${CLINICAL_API_KINDS.join(" / ")}，当前值不合法`,
    backendConfigured: true, checkedAt: new Date().toISOString(),
  });
}

export class DatasourceUnavailableError extends Error {
  status: DatasourceStatus;
  /** 后端 HTTP 状态（401/403 鉴权、409 冲突、404 等）；无则 503 */
  httpStatus: number;
  constructor(status: DatasourceStatus, httpStatus = 503) {
    super(status.detail);
    this.name = "DatasourceUnavailableError";
    this.status = status;
    this.httpStatus = httpStatus;
  }
}

/** 真实适配器专用状态：不依赖 DATA_MODE 环境（适配器本身即真实路径） */
export function realDatasourceStatus(
  state: "connected" | "unavailable" | "unconfigured", detail: string,
): DatasourceStatus {
  return {
    mode: "real", state,
    label: state === "connected" ? "真实数据" : state === "unconfigured" ? "真实数据未配置" : "真实数据不可用",
    detail, backendConfigured: state !== "unconfigured",
    checkedAt: new Date().toISOString(),
  };
}
