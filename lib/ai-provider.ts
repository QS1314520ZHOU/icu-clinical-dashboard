/**
 * AI Provider 框架：统一状态与调用接口，规则摘要与 LLM 严格分开。
 *
 * 状态口径：unconfigured（未开通，不生成假结果）/ demo（DEMO 确定性模拟，
 * 明确标识、非真实模型）/ ready（已开通）为配置状态；
 * failed / timeout 为调用结果状态。AI 仅辅助整理，回答带来源与人工审核要求，
 * 不自动生成医嘱。DEMO Provider 只在演示模式显式启用
 * （AI_DEMO_PROVIDER=1），真实模式禁用，防止模拟回答混入真实数据。
 *
 * LLM 接入（优先于旧 AGENT_* 路径）：AI_ENABLED=true/1 时走 OpenAI 兼容
 * 接口（AI_BASE_URL + AI_MODEL + AI_API_KEY，key 只走环境变量、不回显）。
 * 默认关；enabled 但缺项/地址非法/公网地址未批准 → unconfigured 并在
 * detail 说明（只列变量名）。公网 base-url 默认拒绝：患者事实不得默认
 * 出院，须 AI_ALLOW_EXTERNAL_ENDPOINT=true 且经院方批准；内网/回环放行。
 * AI 未启用时旧 AGENT_API_BASE_URL HTTP 路径保留兼容。
 */
import { dataMode, timeoutEnvMs } from "./datasource";

export type AiProviderState =
  | "unconfigured" | "demo" | "ready" | "failed" | "timeout";

export interface AiStatus {
  state: Extract<AiProviderState, "unconfigured" | "demo" | "ready">;
  configured: boolean;
  demo: boolean;
  label: string;
  detail: string;
}

export interface AiRequest {
  patientId: string;
  /** 已验证的住院记录 id（服务端确认 patientId↔stayId 对应后传入）；
   * Provider 必须限定该 stay 查询，不得按 patientId 自选其他住院 */
  stayId?: string | null;
  question: string;
  /** 结构化上下文摘要，由调用方组装，不含密钥 */
  context: Record<string, unknown>;
}

export interface AiResult {
  state: Extract<AiProviderState, "demo" | "ready">;
  answer: string;
  citations: string[];
  model: string;
  /** 回答恒须人工审核，不自动医嘱 */
  requiresReview: true;
}

export interface AiProvider {
  readonly kind: "unconfigured" | "demo" | "http" | "openai-compatible";
  status(): AiStatus;
  ask(request: AiRequest): Promise<AiResult>;
}

/** LLM 对话消息（OpenAI 兼容 chat completions） */
export interface LlmChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LlmChatResult {
  content: string;
  model: string;
}

/** AI 整理系统提示：仅整理、待人工审核、不下医嘱（ask 与五项功能共用口径） */
export const AI_SYSTEM_PROMPT =
  "你是 ICU 临床工作台的整理助手。只依据用户提供的事实整理成文，"
  + "不得补充事实中没有的数字、诊断或处置；数字必须与事实完全一致；"
  + "不得下医嘱、不得给出用药剂量或治疗指令、不得作出确诊表述；"
  + "筛查/规则结果不是诊断。缺失项明说缺失，不得按正常处理。"
  + "只输出中文临床表述：禁止英文单词、英文缩写以外的字段名、编码、"
  + "集合名、环境变量名与状态代码，指标一律用中文名；仅 SOFA、qSOFA、"
  + "Bundle、ICU-05、MAP、GCS、SpO₂、PaO₂/FiO₂、FiO₂、CRRT 及计量单位可保留。"
  + "待人工审核、已确认等状态必须写中文。"
  + "输出为待人工审核的草稿，医疗判断由医护负责。";

export class AiNotConfiguredError extends Error {
  readonly state = "unconfigured" as const;
  constructor(message = "AI 未开通（AI_ENABLED/AI_BASE_URL/AI_MODEL/AI_API_KEY 或旧 AGENT_API_BASE_URL 未配置），不生成假结果") {
    super(message);
    this.name = "AiNotConfiguredError";
  }
}

export class AiTimeoutError extends Error {
  readonly state = "timeout" as const;
  constructor(timeoutMs: number) {
    super(`临床 AI Agent 调用超时（${timeoutMs}ms）`);
    this.name = "AiTimeoutError";
  }
}

export class AiProviderError extends Error {
  readonly state = "failed" as const;
  constructor(message: string) {
    super(message);
    this.name = "AiProviderError";
  }
}

export class UnconfiguredAiProvider implements AiProvider {
  readonly kind = "unconfigured" as const;
  constructor(
    private detail = "AI 未开通：AI_ENABLED 未开启，且旧 AGENT_API_BASE_URL 未设置",
  ) {}
  status(): AiStatus {
    return {
      state: "unconfigured", configured: false, demo: false,
      label: "AI 未开通（规则解释可用）", detail: this.detail,
    };
  }
  async ask(_request: AiRequest): Promise<AiResult> {
    throw new AiNotConfiguredError();
  }
}

/**
 * DEMO 确定性回答：只整理传入上下文（键排序、标量逐项列出），
 * 上下文缺失明说缺失，不补临床结论；同输入同输出，可测。
 */
export class DemoAiProvider implements AiProvider {
  readonly kind = "demo" as const;
  status(): AiStatus {
    return {
      state: "demo", configured: true, demo: true,
      label: "演示模拟 AI 已启用（非真实模型）",
      detail: "确定性整理传入上下文，不生成临床判断",
    };
  }

  async ask(request: AiRequest): Promise<AiResult> {
    const LABELS: Record<string, string> = {
      mode: "数据模式", bed: "床位", diagnosis: "诊断",
      snapshotHour: "截面小时", snapshotTime: "截面时间", risk: "综合风险",
      sofa: "器官功能评分", qsofa: "快速器官功能评分",
      sepsisTriggered: "脓毒症筛查", latest: "最新指标",
      earlyWarningSignals: "趋势信号", missing: "缺失项",
    };
    const RISK: Record<string, string> = {
      high: "高风险", warn: "警告", watch: "关注", stable: "稳定",
    };
    const METRIC: Record<string, string> = {
      hr: "心率", sbp: "收缩压", dbp: "舒张压", map: "MAP", rr: "呼吸",
      spo2: "SpO₂", temp: "体温", gcs: "GCS", lactate: "乳酸",
      creatinine: "肌酐", bilirubin: "胆红素", platelets: "血小板",
      pfRatio: "PaO₂/FiO₂", urine: "尿量", fio2: "FiO₂",
    };
    const render = (key: string, value: unknown): string => {
      if (key === "mode") return value === "demo" ? "演示" : "真实";
      if (key === "risk") return RISK[String(value)] ?? "未知";
      if (key === "sepsisTriggered") return value ? "已触发" : "未触发";
      if (key === "sofa" && value && typeof value === "object") {
        const v = value as { total?: unknown; complete?: unknown };
        return `总分 ${String(v.total ?? "未知")}${v.complete ? "" : "（不完整）"}`;
      }
      if (key === "latest" && value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>)
          .map(([k, v]) => `${METRIC[k] ?? "指标"} ${String(v)}`).join("；") || "无";
      }
      if (Array.isArray(value)) return value.map(String).join("；") || "无";
      if (value && typeof value === "object") return "已记录";
      return String(value);
    };
    const entries = Object.entries(request.context)
      .filter(([, v]) => v !== null && v !== undefined && v !== "");
    const lines = [
      `【演示模拟回答，非真实模型】针对问题「${request.question}」，`
        + "以下仅整理传入的患者上下文，待人工审核，不自动生成医嘱。",
    ];
    if (!entries.length) {
      lines.push("传入上下文为空，资料不足，无法整理；请先确认患者数据已加载。");
    } else {
      for (const [key, value] of entries.slice(0, 20)) {
        lines.push(`${LABELS[key] ?? "其他信息"}：${render(key, value)}`);
      }
      if (entries.length > 20) {
        lines.push(`其余 ${entries.length - 20} 项上下文未展开。`);
      }
    }
    lines.push("医疗判断由医护负责；缺失项不得按正常处理。");
    return {
      state: "demo",
      answer: lines.join("\n"),
      citations: ["演示模拟上下文"],
      model: "演示模拟",
      requiresReview: true,
    };
  }
}

export interface HttpAiProviderOptions {
  baseUrl: string;
  token?: string | null;
  /** 超时毫秒，可注入便于测试 */
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export class HttpAiProvider implements AiProvider {
  readonly kind = "http" as const;
  private timeoutMs: number;
  private fetchFn: typeof fetch;

  constructor(private opts: HttpAiProviderOptions) {
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  status(): AiStatus {
    return {
      state: "ready", configured: true, demo: false,
      label: "AI 已开通（Agent 服务）",
      detail: "旧 AGENT_API_BASE_URL 服务已配置（未探活）",
    };
  }

  async ask(request: AiRequest): Promise<AiResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(
        `${this.opts.baseUrl.replace(/\/+$/, "")}/api/agent/ask`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.opts.token
              ? { Authorization: `Bearer ${this.opts.token}` } : {}),
          },
          body: JSON.stringify(request),
          signal: controller.signal,
        });
    } catch (error) {
      if (controller.signal.aborted
        || (error instanceof Error && error.name === "AbortError")) {
        throw new AiTimeoutError(this.timeoutMs);
      }
      throw new AiProviderError(
        `临床 AI Agent 调用失败：${error instanceof Error ? error.message : "网络错误"}`);
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new AiProviderError(`AI Agent 服务返回 ${response.status}`);
    }
    let body: Partial<AiResult>;
    try {
      body = (await response.json()) as Partial<AiResult>;
    } catch {
      throw new AiProviderError("AI Agent 响应不是合法 JSON");
    }
    if (typeof body.answer !== "string" || !body.answer.trim()) {
      throw new AiProviderError("AI Agent 响应缺少 answer 字段");
    }
    return {
      state: "ready",
      answer: body.answer,
      citations: Array.isArray(body.citations) ? body.citations.map(String) : [],
      model: typeof body.model === "string" ? body.model : "unknown",
      requiresReview: true,
    };
  }
}

export interface OpenAiCompatibleProviderOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/** chat completions 地址：base 以 /v1 结尾直接拼，否则拼 /v1/chat/completions */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base.endsWith("/v1")
    ? `${base}/chat/completions`
    : `${base}/v1/chat/completions`;
}

const IDENTIFIER_KEY = /^(name|patientName|mrn|admissionNo|phone|mobile|idCard|identity|patientId|stayId|bed|bedNo|externalStayId)$/i;

/** ask() 上下文脱敏：剔除标识类键（递归），患者标识不进模型 */
function sanitizeContext(value: unknown, depth = 0): unknown {
  if (depth > 4) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((v) => sanitizeContext(v, depth + 1));
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (IDENTIFIER_KEY.test(key)) continue;
      const cleaned = sanitizeContext(v, depth + 1);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }
  return value;
}

/**
 * OpenAI 兼容 LLM Provider（院内部署 Ollama/vLLM 等或经批准的外部服务）。
 * 只做整理：system 提示限定不下医嘱；ask() 不把 patientId/stayId 与
 * 标识类上下文字段发给模型。错误/超时走 AiProviderError/AiTimeoutError，
 * 错误信息不回显地址与 key。
 */
export class OpenAiCompatibleProvider implements AiProvider {
  readonly kind = "openai-compatible" as const;
  private timeoutMs: number;
  private fetchFn: typeof fetch;

  constructor(private opts: OpenAiCompatibleProviderOptions) {
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  get model(): string { return this.opts.model; }

  status(): AiStatus {
    return {
      state: "ready", configured: true, demo: false,
      label: `AI 已开通（模型 ${this.opts.model}）`,
      detail: "OpenAI 兼容接口已配置（未探活），输出为待人工审核草稿",
    };
  }

  async chat(
    messages: LlmChatMessage[],
    opts: { temperature?: number; maxTokens?: number } = {},
  ): Promise<LlmChatResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(chatCompletionsUrl(this.opts.baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${this.opts.apiKey}`,
        },
        body: JSON.stringify({
          model: this.opts.model,
          messages,
          temperature: opts.temperature ?? 0.2,
          max_tokens: opts.maxTokens ?? 1500,
          stream: false,
        }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted
        || (error instanceof Error && error.name === "AbortError")) {
        throw new AiTimeoutError(this.timeoutMs);
      }
      throw new AiProviderError("AI 服务连接失败");
    } finally {
      clearTimeout(timer);
    }
    if (!response.ok) {
      throw new AiProviderError(`AI 服务返回 ${response.status}`);
    }
    let body: {
      model?: unknown;
      choices?: { message?: { content?: unknown } }[];
    };
    try {
      body = (await response.json()) as typeof body;
    } catch {
      throw new AiProviderError("AI 服务响应不是合法 JSON");
    }
    const raw = body.choices?.[0]?.message?.content;
    const content = typeof raw === "string"
      ? raw
      : Array.isArray(raw)
        ? raw.map((part) =>
          part && typeof part === "object" && "text" in part
            ? String((part as { text: unknown }).text ?? "") : "").join("")
        : "";
    if (!content.trim()) {
      throw new AiProviderError("AI 服务响应缺少 choices[0].message.content");
    }
    return {
      content: content.trim(),
      model: typeof body.model === "string" && body.model.trim()
        ? body.model : this.opts.model,
    };
  }

  async ask(request: AiRequest): Promise<AiResult> {
    const context = sanitizeContext(request.context ?? {});
    const result = await this.chat([
      { role: "system", content: AI_SYSTEM_PROMPT },
      {
        role: "user",
        content: `问题：${request.question}\n`
          + `该患者上下文（已脱敏，仅据此整理）：${JSON.stringify(context)}`,
      },
    ]);
    return {
      state: "ready",
      answer: result.content,
      citations: ["AI 模型基于传入的脱敏上下文整理，待人工审核"],
      model: result.model,
      requiresReview: true,
    };
  }
}

const truthyEnv = (raw: string | undefined): boolean =>
  ["true", "1"].includes((raw ?? "").trim().toLowerCase());

/** 主机是否内网/回环：私网 IP、回环、链路本地、内网后缀与单标签主机名 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (!host.includes(".") && !host.includes(":")) return true; // 内网单标签主机名
  if (/\.(local|internal|lan|intranet|corp|home)$/.test(host)) return true;
  if (host.includes(":")) {
    // IPv6：回环 ::1、链路本地 fe80::/10、唯一本地 fc00::/7、v4 映射私网
    if (host === "::1" || host === "::") return true;
    if (/^fe[89ab]/.test(host) || /^f[cd]/.test(host)) return true;
    const mapped = host.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    return mapped ? isPrivateOrLoopbackHost(mapped[1]) : false;
  }
  const parts = host.split(".");
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const [a, b] = parts.map(Number);
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    return false;
  }
  return false;
}

export type LlmConfigResolution =
  | { state: "disabled" }
  | { state: "unconfigured"; missing: string[]; detail: string }
  | {
      state: "ready"; baseUrl: string; model: string; apiKey: string;
      timeoutMs: number; external: boolean;
    };

/**
 * 解析 AI_* LLM 配置（默认关）。enabled 但缺项/地址非法/公网未批准 →
 * unconfigured，detail 只列变量名与原因，不回显任何配置值。
 */
export function resolveLlmConfig(
  env: Record<string, string | undefined> = process.env,
): LlmConfigResolution {
  if (!truthyEnv(env.AI_ENABLED)) return { state: "disabled" };
  const baseUrl = env.AI_BASE_URL?.trim() ?? "";
  const model = env.AI_MODEL?.trim() ?? "";
  const apiKey = env.AI_API_KEY?.trim() ?? "";
  const missing = [
    ...(!baseUrl ? ["AI_BASE_URL"] : []),
    ...(!model ? ["AI_MODEL"] : []),
    ...(!apiKey ? ["AI_API_KEY"] : []),
  ];
  if (missing.length) {
    return {
      state: "unconfigured", missing,
      detail: `AI 已启用但配置不完整，缺 ${missing.join("、")}（只列变量名）`,
    };
  }
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return {
      state: "unconfigured", missing: [],
      detail: "AI_BASE_URL 不是合法地址（不回显值），AI 未开通",
    };
  }
  if ((url.protocol !== "http:" && url.protocol !== "https:")
    || url.username || url.password || url.search || url.hash) {
    return {
      state: "unconfigured", missing: [],
      detail: "AI_BASE_URL 须为不含账号/查询串的 http(s) 地址，AI 未开通",
    };
  }
  const external = !isPrivateOrLoopbackHost(url.hostname);
  if (external && !truthyEnv(env.AI_ALLOW_EXTERNAL_ENDPOINT)) {
    return {
      state: "unconfigured", missing: [],
      detail: "AI_BASE_URL 为公网地址，默认拒绝（患者事实不得默认出院）；"
        + "须经院方批准后设置 AI_ALLOW_EXTERNAL_ENDPOINT=true",
    };
  }
  const timeoutRaw = Number(env.AI_TIMEOUT_MS?.trim());
  return {
    state: "ready", baseUrl, model, apiKey, external,
    timeoutMs: Number.isFinite(timeoutRaw)
      && timeoutRaw >= 10 && timeoutRaw <= 120_000 ? timeoutRaw : 30_000,
  };
}

export interface GetAiProviderOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/** LLM Provider（AI_* 已开通时）；未启用/未开通返回 null，原因见 resolveLlmConfig */
export function getLlmProvider(
  opts: GetAiProviderOptions = {},
): OpenAiCompatibleProvider | null {
  const config = resolveLlmConfig({
    AI_ENABLED: process.env.AI_ENABLED,
    AI_BASE_URL: process.env.AI_BASE_URL,
    AI_MODEL: process.env.AI_MODEL,
    AI_API_KEY: process.env.AI_API_KEY,
    AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
    AI_ALLOW_EXTERNAL_ENDPOINT: process.env.AI_ALLOW_EXTERNAL_ENDPOINT,
  });
  if (config.state !== "ready") return null;
  return new OpenAiCompatibleProvider({
    baseUrl: config.baseUrl, model: config.model, apiKey: config.apiKey,
    timeoutMs: opts.timeoutMs ?? config.timeoutMs,
    fetchFn: opts.fetchFn,
  });
}

/**
 * Provider 选择：AI_* LLM 优先（已开通走 OpenAI 兼容；已启用但配置
 * 不完整/公网未批准明确未开通，不静默回退旧路径掩盖配置错误）；
 * AI 未启用时旧 AGENT_API_BASE_URL → HTTP；否则仅演示模式且
 * AI_DEMO_PROVIDER=1 → DEMO 模拟，真实模式禁用模拟。
 */
export function getAiProvider(opts: GetAiProviderOptions = {}): AiProvider {
  const llm = resolveLlmConfig({
    AI_ENABLED: process.env.AI_ENABLED,
    AI_BASE_URL: process.env.AI_BASE_URL,
    AI_MODEL: process.env.AI_MODEL,
    AI_API_KEY: process.env.AI_API_KEY,
    AI_TIMEOUT_MS: process.env.AI_TIMEOUT_MS,
    AI_ALLOW_EXTERNAL_ENDPOINT: process.env.AI_ALLOW_EXTERNAL_ENDPOINT,
  });
  if (llm.state === "ready") {
    return new OpenAiCompatibleProvider({
      baseUrl: llm.baseUrl, model: llm.model, apiKey: llm.apiKey,
      timeoutMs: opts.timeoutMs ?? llm.timeoutMs,
      fetchFn: opts.fetchFn,
    });
  }
  if (llm.state === "unconfigured") {
    return new UnconfiguredAiProvider(llm.detail);
  }
  const base = process.env.AGENT_API_BASE_URL?.trim();
  if (base) {
    return new HttpAiProvider({
      baseUrl: base,
      token: process.env.AGENT_API_TOKEN?.trim() || null,
      timeoutMs: opts.timeoutMs ?? timeoutEnvMs("AGENT_TIMEOUT_MS", 30_000),
      fetchFn: opts.fetchFn,
    });
  }
  const demoEnabled = process.env.AI_DEMO_PROVIDER?.trim() === "1";
  if (demoEnabled && dataMode() === "demo") return new DemoAiProvider();
  if (demoEnabled && dataMode() === "real") {
    return new UnconfiguredAiProvider(
      "真实模式禁用 DEMO 模拟 AI（AI_DEMO_PROVIDER 不生效），且 AI 未开通");
  }
  return new UnconfiguredAiProvider();
}

export function aiProviderStatus(): AiStatus {
  return getAiProvider().status();
}
