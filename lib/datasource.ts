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
  checkedAt: string;
  database?: DatabaseStatus;
}

export function dataMode(): DataMode | "invalid" {
  const raw = (process.env.DATA_MODE ?? "demo").trim().toLowerCase();
  if (raw === "demo" || raw === "real") return raw;
  return "invalid";
}

export function backendBaseUrl(): string | null {
  const raw = process.env.CLINICAL_API_BASE_URL?.trim();
  return raw ? raw.replace(/\/+$/, "") : null;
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
    return {
      mode, state: "demo", label: "演示数据",
      detail: "模拟种子数据，非真实患者数据",
      backendConfigured: backendBaseUrl() !== null, checkedAt,
    };
  }
  if (!backendBaseUrl()) {
    return {
      mode, state: "unconfigured", label: "真实数据未配置",
      detail: "DATA_MODE=real 但未配置 CLINICAL_API_BASE_URL，不回退演示数据",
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
  return {
    mode, state: "connected", label: "真实数据",
    detail: probe?.detail ?? "已配置真实后端",
    backendConfigured: true, checkedAt,
  };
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
