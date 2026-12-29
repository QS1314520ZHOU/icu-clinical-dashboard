/**
 * 部署启动自检（纯函数）：配置完整性检查，只报配置项名与状态，
 * 永不回显地址、令牌或连接串。供 /api/health 与部署验收使用。
 *
 * 口径（单服务拓扑：sepsis Java jar + dashboard standalone 单包、
 * 一个对外端口（Java 回环 8081），ICU-05 并入 Java，不依赖 quality Python 服务）：
 * - demo 模式无必填项，自检通过（明确标演示）；
 * - real 模式必填：CLINICAL_API_BASE_URL（合法 http(s)；单包部署
 *   可为本机回环地址）、CLINICAL_API_KIND 合法（单包 部署
 *   显式设 sepsis-java）、patient-card 时 CLINICAL_DEPT_CODE
 *   非脏值、HOST_ALLOWED_ORIGINS、HOST_AUTH_VERIFY_URL；
 * - 旧 quality 服务不再需要：ICU-05 由 Java 后端内算
 *   （GET /api/v1/quality/icu05-summary?days=，与临床后端同址
 *   同令牌，QUALITY_DAYS 默认 7），未配置不降级、不阻断；
 * - 其余推荐项缺失只降级提示（agent/mongo/令牌），不冒充已接通；
 * - DATA_MODE 非法或必填缺失 = unconfigured，禁止启用 real。
 */
import { isDirtyDeptCode } from "./dept-code";

export interface DeploymentCheckItem {
  key: string;
  label: string;
  required: boolean;
  configured: boolean;
  detail: string;
}

export interface DeploymentCheck {
  mode: "demo" | "real" | "invalid";
  state: "ok" | "degraded" | "unconfigured" | "invalid";
  label: string;
  items: DeploymentCheckItem[];
  /** 必填缺失/非法项（仅配置项名） */
  blockers: string[];
  checkedAt: string;
}

type Env = Record<string, string | undefined>;

function present(env: Env, name: string): boolean {
  return Boolean(env[name]?.trim());
}

function validHttpUrl(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function validOrigins(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  return raw.split(",").every((part) => {
    const origin = part.trim();
    if (!origin || origin.includes("*")) return false;
    try {
      const url = new URL(origin);
      return (url.protocol === "http:" || url.protocol === "https:")
        && url.pathname === "/" && !url.search && !url.hash;
    } catch {
      return false;
    }
  });
}

export function deploymentCheck(env: Env = process.env): DeploymentCheck {
  const rawMode = (env.DATA_MODE ?? "demo").trim().toLowerCase();
  const mode = rawMode === "demo" || rawMode === "real" ? rawMode : "invalid";
  const checkedAt = new Date().toISOString();
  if (mode === "invalid") {
    return {
      mode, state: "invalid", label: "部署配置错误：DATA_MODE 只能是 demo 或 real",
      items: [], blockers: ["DATA_MODE"], checkedAt,
    };
  }
  const real = mode === "real";
  const kind = (env.CLINICAL_API_KIND ?? "clinical").trim();
  const kindValid = ["clinical", "sepsis-java", "patient-card"].includes(kind);
  const deptCode = env.CLINICAL_DEPT_CODE?.trim() ?? "";
  const items: DeploymentCheckItem[] = [
    {
      key: "CLINICAL_API_BASE_URL", label: "Java 后端地址（单包 同源可为本机地址）",
      required: real,
      configured: validHttpUrl(env.CLINICAL_API_BASE_URL),
      detail: present(env, "CLINICAL_API_BASE_URL")
        ? (validHttpUrl(env.CLINICAL_API_BASE_URL) ? "已配置" : "已配置但不是合法 http(s) 地址")
        : "未配置（真实模式必填；单包 同源部署填本机地址）",
    },
    {
      key: "CLINICAL_API_KIND", label: "临床后端类型", required: real,
      configured: kindValid,
      detail: kindValid ? `已配置（${kind}）` : "取值不合法",
    },
    {
      key: "CLINICAL_DEPT_CODE", label: "科室编码",
      required: real && kind === "patient-card",
      configured: Boolean(deptCode) && !isDirtyDeptCode(deptCode),
      detail: !deptCode ? "未配置"
        : isDirtyDeptCode(deptCode) ? "为占位/脏科室串，禁止作为科室范围"
          : "已配置",
    },
    {
      key: "CLINICAL_API_TOKEN", label: "临床后端令牌", required: false,
      configured: present(env, "CLINICAL_API_TOKEN"),
      detail: present(env, "CLINICAL_API_TOKEN") ? "已配置" : "未配置（后端若需鉴权将失败）",
    },
    {
      key: "HOST_ALLOWED_ORIGINS", label: "宿主 origin 白名单", required: real,
      configured: validOrigins(env.HOST_ALLOWED_ORIGINS),
      detail: present(env, "HOST_ALLOWED_ORIGINS")
        ? (validOrigins(env.HOST_ALLOWED_ORIGINS) ? "已配置" : "格式不合法（须精确 origin，无通配/路径）")
        : "未配置（真实模式拒绝宿主授权消息）",
    },
    {
      key: "HOST_AUTH_VERIFY_URL", label: "宿主授权校验接口", required: real,
      configured: validHttpUrl(env.HOST_AUTH_VERIFY_URL),
      detail: present(env, "HOST_AUTH_VERIFY_URL")
        ? (validHttpUrl(env.HOST_AUTH_VERIFY_URL) ? "已配置" : "不是合法 http(s) 地址")
        : "未配置（真实模式写操作拒绝）",
    },
    {
      key: "QUALITY_API_BASE_URL", label: "ICU-05 质控（旧 quality 服务，可选）",
      required: false,
      // 未配置不算降级：ICU-05 已并入 Java 后端内算，不依赖 quality 服务。
      configured: !present(env, "QUALITY_API_BASE_URL")
        || validHttpUrl(env.QUALITY_API_BASE_URL),
      detail: present(env, "QUALITY_API_BASE_URL")
        ? (validHttpUrl(env.QUALITY_API_BASE_URL)
          ? "已配置（旧 quality 服务兼容路径）" : "不是合法 http(s) 地址")
        : "未配置（ICU-05 由 Java 后端内算）",
    },
    {
      key: "QUALITY_DAYS", label: "ICU-05 汇总天数（Java 内算）",
      required: false,
      configured: !present(env, "QUALITY_DAYS")
        || /^[1-9]\d*$/.test(env.QUALITY_DAYS?.trim() ?? ""),
      detail: !present(env, "QUALITY_DAYS")
        ? "未配置（默认 7 天）"
        : /^[1-9]\d*$/.test(env.QUALITY_DAYS?.trim() ?? "")
          ? "已配置" : "不是正整数（将按默认 7 天处理）",
    },
    {
      key: "AI_ENABLED", label: "AI LLM（OpenAI 兼容）", required: false,
      configured: ["true", "1"].includes(
        (env.AI_ENABLED ?? "").trim().toLowerCase())
        && validHttpUrl(env.AI_BASE_URL)
        && present(env, "AI_MODEL") && present(env, "AI_API_KEY"),
      detail: !["true", "1"].includes((env.AI_ENABLED ?? "").trim().toLowerCase())
        ? "未开通（默认关；真实模式 AI 五项 503 不生成）"
        : validHttpUrl(env.AI_BASE_URL)
          && present(env, "AI_MODEL") && present(env, "AI_API_KEY")
          ? "已开通配置齐全（未探活；公网地址另须院方批准）"
          : "已启用但配置不完整（缺 AI_BASE_URL/AI_MODEL/AI_API_KEY 之一）",
    },
    {
      key: "AGENT_API_BASE_URL", label: "AI Agent 服务（旧路径）", required: false,
      configured: validHttpUrl(env.AGENT_API_BASE_URL),
      detail: present(env, "AGENT_API_BASE_URL")
        ? (validHttpUrl(env.AGENT_API_BASE_URL) ? "已配置" : "不是合法 http(s) 地址")
        : "未配置（AI 未启用时无旧路径可用）",
    },
    {
      key: "MONGODB_URI", label: "本系统 MongoDB 持久化", required: false,
      configured: present(env, "MONGODB_URI"),
      detail: present(env, "MONGODB_URI") ? "已配置"
        : real ? "未配置（真实模式无审计镜像）" : "未配置（演示预警存本地文件）",
    },
    {
      key: "DASHBOARD_MUTATION_TOKEN", label: "写操作叠加守卫", required: false,
      configured: present(env, "DASHBOARD_MUTATION_TOKEN"),
      detail: present(env, "DASHBOARD_MUTATION_TOKEN") ? "已配置" : "未配置",
    },
  ];
  const blockers = items
    .filter((i) => i.required && !i.configured)
    .map((i) => i.key);
  if (!real) {
    return {
      mode, state: "ok", label: "演示模式部署自检通过（非真实数据）",
      items, blockers: [], checkedAt,
    };
  }
  if (blockers.length) {
    return {
      mode, state: "unconfigured",
      label: `真实模式配置不完整，禁止启用：缺 ${blockers.join("、")}`,
      items, blockers, checkedAt,
    };
  }
  const degraded = items.some((i) => !i.required && !i.configured);
  return {
    mode,
    state: degraded ? "degraded" : "ok",
    label: degraded
      ? "真实模式必填配置齐全，部分可选服务未配置（见逐项）"
      : "真实模式配置齐全（仍须真实联调验收后方可启用）",
    items, blockers: [], checkedAt,
  };
}
