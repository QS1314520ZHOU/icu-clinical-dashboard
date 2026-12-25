/**
 * AI Provider 框架：统一状态与调用接口，规则摘要与 LLM 严格分开。
 *
 * 状态口径：unconfigured（未配置，不生成假结果）/ demo（DEMO 确定性模拟，
 * 明确标识、非真实模型）/ ready（真实服务已配置）为配置状态；
 * failed / timeout 为调用结果状态。AI 仅辅助整理，回答带来源与人工审核要求，
 * 不自动生成医嘱。DEMO Provider 只在演示模式显式启用
 * （AI_DEMO_PROVIDER=1），真实模式禁用，防止模拟回答混入真实数据。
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
  readonly kind: "unconfigured" | "demo" | "http";
  status(): AiStatus;
  ask(request: AiRequest): Promise<AiResult>;
}

export class AiNotConfiguredError extends Error {
  readonly state = "unconfigured" as const;
  constructor(message = "临床 AI Agent 未配置（AGENT_API_BASE_URL），不生成假结果") {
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
  constructor(private detail = "AGENT_API_BASE_URL 未设置") {}
  status(): AiStatus {
    return {
      state: "unconfigured", configured: false, demo: false,
      label: "临床 AI Agent 未配置（规则解释可用）", detail: this.detail,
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
      label: "DEMO 模拟 AI 已启用（非真实模型）",
      detail: "确定性整理传入上下文，不生成临床判断",
    };
  }

  async ask(request: AiRequest): Promise<AiResult> {
    const entries = Object.entries(request.context)
      .filter(([, v]) => v !== null && v !== undefined && v !== "")
      .sort(([a], [b]) => a.localeCompare(b));
    const lines = [
      `【DEMO 模拟回答，非真实模型】针对问题「${request.question}」，`
        + `以下仅整理传入的患者 ${request.patientId} 上下文，待人工审核，不自动生成医嘱。`,
      ...(request.stayId
        ? [`住院记录范围：${request.stayId}（已验证 stay，不跨住院）`] : []),
    ];
    if (!entries.length) {
      lines.push("传入上下文为空，资料不足，无法整理；请先确认患者数据已加载。");
    } else {
      for (const [key, value] of entries.slice(0, 20)) {
        const text = typeof value === "object"
          ? JSON.stringify(value).slice(0, 200) : String(value).slice(0, 200);
        lines.push(`${key}：${text}`);
      }
      if (entries.length > 20) {
        lines.push(`其余 ${entries.length - 20} 项上下文未展开。`);
      }
    }
    lines.push("医疗判断由医护负责；缺失项不得按正常处理。");
    return {
      state: "demo",
      answer: lines.join("\n"),
      citations: ["DEMO 模拟上下文（调用方传入 context）"],
      model: "demo-deterministic",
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
      label: "临床 AI Agent 已配置", detail: "真实 AI 服务已配置（未探活）",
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

export interface GetAiProviderOptions {
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

/**
 * Provider 选择：配置 AGENT_API_BASE_URL → 真实 HTTP；
 * 否则仅演示模式且 AI_DEMO_PROVIDER=1 → DEMO 模拟；
 * 真实模式即使设置 AI_DEMO_PROVIDER 也禁用模拟，明确未配置。
 */
export function getAiProvider(opts: GetAiProviderOptions = {}): AiProvider {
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
      "真实模式禁用 DEMO 模拟 AI（AI_DEMO_PROVIDER 不生效），且未配置真实 AI 服务");
  }
  return new UnconfiguredAiProvider();
}

export function aiProviderStatus(): AiStatus {
  return getAiProvider().status();
}
