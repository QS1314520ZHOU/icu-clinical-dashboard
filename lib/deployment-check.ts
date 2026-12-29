/**
 * 部署启动自检（纯函数）：配置完整性检查，只报配置项名与状态，
 * 永不回显地址、令牌或连接串。供 /api/health 与部署验收使用。
 *
 * 口径（单服务拓扑：sepsis Java jar + dashboard standalone 单包、
 * 一个对外端口（Java 回环 8081），ICU-05 并入 Java，不依赖 quality Python 服务）：
 * - DATA_MODE 须显式声明：缺省 demo 只算降级警告，不报自检通过，
 *   避免真实部署漏配时静默跑演示数据还显示健康；
 * - 模式交叉校验：DEMO_MODE / CLINICAL_SOURCE_MODE 若可见
 *   （单包隔离前/开发同进程）必须与 DATA_MODE 同为演示或同为真实，
 *   不一致为阻断项；单包启动脚本另做强制校验拒绝启动；
 * - real 必填：CLINICAL_API_BASE_URL、CLINICAL_API_KIND 合法、
 *   CLINICAL_DEPT_CODE（本部署科室编码，宿主授权比对基准，
 *   全部 kind 必填且非脏值）、sepsis-java 时 CLINICAL_API_TOKEN
 *   （Java /api/** 全部需认证，缺令牌必然 401，不得标可选）、
 *   HOST_ALLOWED_ORIGINS、HOST_AUTH_VERIFY_URL；
 * - AI 未开通是合法状态不降级；已启用但缺项/公网未批准/真实模式
 *   启用演示模拟为降级；旧 AGENT 路径已配置且合法时 AI 项按已开通
 *   标注，不与 AI_ENABLED=false 互相矛盾；
 * - 旧 quality 服务未配置时：sepsis-java 由 Java 内算不降级，
 *   其它 kind 无 ICU-05 来源，降级明示，不冒充已接通；
 * - demo 模式：可选服务未配置不降级，但显式配错（非法 kind、
 *   脏科室、AI 启用不完整、模式不一致等）降级，不报假通过。
 */
import { isDirtyDeptCode } from "./dept-code";
import { dataModeExplicit, modeConsistency } from "./datasource";
import { APP_VERSION } from "./version";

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
  /** dashboard 版本（package.json 唯一来源，与单包标记一致） */
  dashboardVersion: string;
  items: DeploymentCheckItem[];
  /** 必填缺失/非法项（仅配置项名） */
  blockers: string[];
  checkedAt: string;
}

type Env = Record<string, string | undefined>;

interface Item extends DeploymentCheckItem {
  /** 显式配错（与未配置区分）：demo 模式也降级 */
  misconfigured?: boolean;
}

function present(env: Env, name: string): boolean {
  return Boolean(env[name]?.trim());
}

function validHttpUrl(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const url = new URL(raw.trim());
    return (url.protocol === "http:" || url.protocol === "https:")
      && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "::1" || host.endsWith(".local")
    || host.endsWith(".internal") || host.endsWith(".intranet")) return true;
  const m = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || a === 0;
}

function validOrigins(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  return raw.split(",").every((part) => {
    const origin = part.trim();
    if (!origin || origin.includes("*")) return false;
    try {
      const url = new URL(origin);
      return (url.protocol === "http:" || url.protocol === "https:")
        && url.pathname === "/" && !url.search && !url.hash
        && !url.username && !url.password;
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
      dashboardVersion: APP_VERSION,
      items: [], blockers: ["DATA_MODE"], checkedAt,
    };
  }
  const real = mode === "real";
  const explicit = dataModeExplicit(env);
  const consistency = modeConsistency(env);
  const kind = (env.CLINICAL_API_KIND ?? "clinical").trim();
  const kindValid = ["clinical", "sepsis-java", "patient-card"].includes(kind);
  const deptCode = env.CLINICAL_DEPT_CODE?.trim() ?? "";
  const aiEnabled = ["true", "1"].includes((env.AI_ENABLED ?? "").trim().toLowerCase());
  const aiComplete = aiEnabled && validHttpUrl(env.AI_BASE_URL)
    && present(env, "AI_MODEL") && present(env, "AI_API_KEY");
  const aiPublicUnapproved = aiComplete
    && !isPrivateHost(new URL(env.AI_BASE_URL!.trim()).hostname)
    && !["true", "1"].includes((env.AI_ALLOW_EXTERNAL_ENDPOINT ?? "").trim().toLowerCase());
  const legacyAgent = validHttpUrl(env.AGENT_API_BASE_URL);
  const demoProvider = ["1", "true"].includes((env.AI_DEMO_PROVIDER ?? "").trim().toLowerCase());
  const portRaw = env.PORT?.trim() ?? "";
  const portValid = !portRaw || (/^\d+$/.test(portRaw)
    && Number(portRaw) >= 1 && Number(portRaw) <= 65535 && Number(portRaw) !== 8081);
  const hostnameRaw = env.HOSTNAME?.trim() ?? "";
  const hostnameValid = !hostnameRaw
    || /^[A-Za-z0-9._:-]+$/.test(hostnameRaw);
  const mongoRaw = env.MONGODB_URI?.trim() ?? "";
  const mongoValid = !mongoRaw || /^mongodb(\+srv)?:\/\//.test(mongoRaw);
  const qualityDaysRaw = env.QUALITY_DAYS?.trim() ?? "";
  const qualityDaysValid = !qualityDaysRaw
    || (/^[1-9]\d*$/.test(qualityDaysRaw) && Number(qualityDaysRaw) <= 31);
  const items: Item[] = [
    {
      key: "DATA_MODE", label: "数据模式声明", required: true,
      configured: explicit,
      misconfigured: !explicit,
      detail: explicit
        ? `已显式声明（${mode === "demo" ? "演示" : "真实"}）`
        : "未配置，缺省按演示运行；部署须显式设置 DATA_MODE，缺省不算部署声明",
    },
    {
      key: "DEMO_MODE", label: "模式一致性（DATA_MODE / DEMO_MODE / CLINICAL_SOURCE_MODE）",
      required: true,
      configured: consistency.consistent,
      misconfigured: !consistency.consistent,
      detail: consistency.consistent
        ? "三项模式一致（Java 变量经单包隔离时由启动脚本强制校验）"
        : consistency.detail,
    },
    {
      key: "CLINICAL_API_BASE_URL", label: "Java 后端地址（单包同源可为本机地址）",
      required: real,
      configured: validHttpUrl(env.CLINICAL_API_BASE_URL),
      misconfigured: present(env, "CLINICAL_API_BASE_URL")
        && !validHttpUrl(env.CLINICAL_API_BASE_URL),
      detail: present(env, "CLINICAL_API_BASE_URL")
        ? (validHttpUrl(env.CLINICAL_API_BASE_URL) ? "已配置" : "已配置但不是合法 http(s) 地址")
        : "未配置（真实模式必填；单包同源部署填本机地址）",
    },
    {
      key: "CLINICAL_API_KIND", label: "临床后端类型", required: real,
      configured: kindValid && (!real || present(env, "CLINICAL_API_KIND")),
      misconfigured: !kindValid,
      detail: kindValid
        ? (present(env, "CLINICAL_API_KIND") ? `已配置（${kind}）` : `未显式配置，缺省 ${kind}；单包部署须显式设 sepsis-java`)
        : "取值不合法",
    },
    {
      key: "CLINICAL_DEPT_CODE",
      label: "本部署科室编码（宿主授权比对基准，非前端可选范围）",
      required: real,
      configured: Boolean(deptCode) && !isDirtyDeptCode(deptCode),
      misconfigured: Boolean(deptCode) && isDirtyDeptCode(deptCode),
      detail: !deptCode
        ? "未配置（真实模式必填：宿主授权按此编码比对科室范围，未配置拒绝全部受保护读写）"
        : isDirtyDeptCode(deptCode) ? "为占位/脏科室串，禁止作为科室范围"
          : "已配置",
    },
    {
      key: "CLINICAL_API_TOKEN", label: "临床后端令牌", required: real && kind === "sepsis-java",
      configured: present(env, "CLINICAL_API_TOKEN"),
      detail: present(env, "CLINICAL_API_TOKEN") ? "已配置"
        : kind === "sepsis-java"
          ? "未配置（Java 接口全部需认证，真实模式必填，缺令牌必然鉴权失败）"
          : "未配置（该后端类型若需鉴权将失败）",
    },
    {
      key: "HOST_ALLOWED_ORIGINS", label: "宿主 origin 白名单", required: real,
      configured: validOrigins(env.HOST_ALLOWED_ORIGINS),
      misconfigured: present(env, "HOST_ALLOWED_ORIGINS")
        && !validOrigins(env.HOST_ALLOWED_ORIGINS),
      detail: present(env, "HOST_ALLOWED_ORIGINS")
        ? (validOrigins(env.HOST_ALLOWED_ORIGINS) ? "已配置" : "格式不合法（须精确 origin，无通配/路径）")
        : "未配置（真实模式拒绝宿主授权消息）",
    },
    {
      key: "HOST_AUTH_VERIFY_URL", label: "宿主授权校验接口", required: real,
      configured: validHttpUrl(env.HOST_AUTH_VERIFY_URL),
      misconfigured: present(env, "HOST_AUTH_VERIFY_URL")
        && !validHttpUrl(env.HOST_AUTH_VERIFY_URL),
      detail: present(env, "HOST_AUTH_VERIFY_URL")
        ? (validHttpUrl(env.HOST_AUTH_VERIFY_URL)
          ? (present(env, "HOST_AUTH_VERIFY_TOKEN")
            ? "已配置" : "已配置校验地址，但未配置校验令牌（宿主侧若校验调用方将失败）")
          : "不是合法 http(s) 地址")
        : "未配置（真实模式写操作拒绝）",
    },
    {
      key: "QUALITY_API_BASE_URL", label: "ICU-05 质控来源",
      required: false,
      configured: present(env, "QUALITY_API_BASE_URL")
        ? validHttpUrl(env.QUALITY_API_BASE_URL)
        : kind === "sepsis-java",
      misconfigured: present(env, "QUALITY_API_BASE_URL")
        && !validHttpUrl(env.QUALITY_API_BASE_URL),
      detail: present(env, "QUALITY_API_BASE_URL")
        ? (validHttpUrl(env.QUALITY_API_BASE_URL)
          ? "已配置（旧 quality 服务兼容路径）" : "不是合法 http(s) 地址")
        : kind === "sepsis-java"
          ? "未配置旧服务（ICU-05 由 Java 后端内算）"
          : "未配置（该后端类型无 Java 内算，ICU-05 质控不可用）",
    },
    {
      key: "QUALITY_DAYS", label: "ICU-05 汇总天数（Java 内算）",
      required: false,
      configured: qualityDaysValid,
      misconfigured: !qualityDaysValid,
      detail: !qualityDaysRaw
        ? "未配置（默认 7 天）"
        : qualityDaysValid
          ? "已配置" : "不是 1–31 的正整数（将按默认 7 天处理，请修正配置）",
    },
    {
      key: "AI_ENABLED", label: "AI（大模型/旧 Agent/演示模拟）", required: false,
      configured: aiComplete && !aiPublicUnapproved
        || (!aiEnabled && (legacyAgent || (demoProvider && !real) || !demoProvider)),
      misconfigured: (aiEnabled && !aiComplete) || aiPublicUnapproved
        || (demoProvider && real && !aiEnabled && !legacyAgent),
      detail: aiEnabled
        ? !aiComplete
          ? "已启用但配置不完整（缺 AI_BASE_URL/AI_MODEL/AI_API_KEY 之一），AI 未开通"
          : aiPublicUnapproved
            ? "已启用且配置齐全，但为公网地址且未批准外发，AI 未开通"
            : "已开通配置齐全（未探活）"
        : legacyAgent
          ? "大模型未启用，旧 Agent 问答路径已配置；AI 功能草稿仍须 AI_* 大模型，未开通时真实模式明确报错"
          : demoProvider
            ? real
              ? "演示模拟在真实模式禁用，AI 未开通"
              : "演示确定性模拟已启用（明确标 DEMO，非真实模型）"
            : "未开通（默认关；AI 功能明确提示未开通，不生成假结果）",
    },
    {
      key: "AGENT_API_BASE_URL", label: "AI Agent 服务（旧路径）", required: false,
      configured: !present(env, "AGENT_API_BASE_URL") || legacyAgent,
      misconfigured: present(env, "AGENT_API_BASE_URL") && !legacyAgent,
      detail: present(env, "AGENT_API_BASE_URL")
        ? (legacyAgent ? "已配置" : "不是合法 http(s) 地址")
        : "未配置（可选兼容路径）",
    },
    {
      key: "MONGODB_URI", label: "本系统 MongoDB 持久化", required: false,
      configured: present(env, "MONGODB_URI") && mongoValid,
      misconfigured: present(env, "MONGODB_URI") && !mongoValid,
      detail: present(env, "MONGODB_URI")
        ? (mongoValid ? "已配置" : "不是合法 MongoDB 连接串")
        : real ? "未配置（真实模式无审计镜像）" : "未配置（演示预警存本地文件）",
    },
    {
      key: "DASHBOARD_MUTATION_TOKEN", label: "写操作叠加守卫", required: false,
      configured: true,
      detail: present(env, "DASHBOARD_MUTATION_TOKEN")
        ? "已配置" : "未配置（可选叠加守卫，宿主授权仍为写操作前提）",
    },
    {
      key: "PORT", label: "dashboard 对外端口", required: false,
      configured: portValid,
      misconfigured: !portValid,
      detail: !portRaw ? "未配置（默认 3000）"
        : portValid ? "已配置" : "不合法（应为 1–65535 且不能与 Java 回环端口 8081 相同）",
    },
    {
      key: "HOSTNAME", label: "dashboard 监听地址", required: false,
      configured: hostnameValid,
      misconfigured: !hostnameValid,
      detail: !hostnameRaw ? "未配置（单包默认监听全部网卡）"
        : hostnameValid ? "已配置" : "不合法（应为 IP 或主机名）",
    },
  ];
  const publicItems: DeploymentCheckItem[] = items.map(
    ({ misconfigured: _m, ...rest }) => rest);
  const blockers = items
    .filter((i) => i.required && !i.configured && (real || i.key === "DEMO_MODE"))
    .map((i) => i.key);
  if (blockers.length) {
    return {
      mode, state: "unconfigured",
      label: `${real ? "真实" : "演示"}模式配置不一致/不完整，禁止启用：${blockers.join("、")}`,
      dashboardVersion: APP_VERSION,
      items: publicItems, blockers, checkedAt,
    };
  }
  if (!real) {
    const degraded = items.some((i) => i.misconfigured);
    return {
      mode,
      state: degraded ? "degraded" : "ok",
      label: degraded
        ? "演示模式运行中，但有配置问题（见逐项；非真实数据）"
        : "演示模式部署自检通过（非真实数据）",
      dashboardVersion: APP_VERSION,
      items: publicItems, blockers: [], checkedAt,
    };
  }
  const degraded = items.some((i) => i.misconfigured
    || (!i.required && !i.configured));
  return {
    mode,
    state: degraded ? "degraded" : "ok",
    label: degraded
      ? "真实模式必填配置齐全，部分可选服务未配置或配错（见逐项）"
      : "真实模式配置齐全（仍须真实联调与影子对账验收后方可启用）",
    dashboardVersion: APP_VERSION,
    items: publicItems, blockers: [], checkedAt,
  };
}
