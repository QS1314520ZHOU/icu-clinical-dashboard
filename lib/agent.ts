/**
 * 临床 AI Agent 接口层：只定义契约与禁用状态。
 * 未配置 AGENT_API_BASE_URL 时明确禁用，界面不显示假 AI 结果；
 * 规则解释（SOFA/脓毒症证据链）是确定性规则输出，不冒充 AI。
 * 复用方向见 docs/REUSE_AUDIT.md（icu-sepsis-intelligence AiAssistService）。
 */

export interface AgentRequest {
  patientId: string;
  question: string;
  /** 结构化上下文摘要，由调用方组装，不含密钥 */
  context: Record<string, unknown>;
}

export interface AgentResponse {
  answer: string;
  /** 引用来源标识，如知识库条目 id */
  citations: string[];
  model: string;
}

export interface AgentClient {
  readonly configured: boolean;
  ask(request: AgentRequest): Promise<AgentResponse>;
}

export class AgentNotConfiguredError extends Error {
  constructor() {
    super("临床 AI Agent 未配置（AGENT_API_BASE_URL），不生成假结果");
    this.name = "AgentNotConfiguredError";
  }
}

class DisabledAgentClient implements AgentClient {
  readonly configured = false;
  async ask(): Promise<AgentResponse> {
    throw new AgentNotConfiguredError();
  }
}

class HttpAgentClient implements AgentClient {
  readonly configured = true;
  constructor(private baseUrl: string, private token: string | null) {}

  async ask(request: AgentRequest): Promise<AgentResponse> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30_000);
    try {
      const response = await fetch(`${this.baseUrl}/api/agent/ask`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        },
        body: JSON.stringify(request),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`AI Agent 服务返回 ${response.status}`);
      }
      const body = (await response.json()) as Partial<AgentResponse>;
      if (typeof body.answer !== "string") {
        throw new Error("AI Agent 响应缺少 answer 字段");
      }
      return {
        answer: body.answer,
        citations: Array.isArray(body.citations) ? body.citations.map(String) : [],
        model: typeof body.model === "string" ? body.model : "unknown",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

export function getAgentClient(): AgentClient {
  const base = process.env.AGENT_API_BASE_URL?.trim();
  if (!base) return new DisabledAgentClient();
  return new HttpAgentClient(
    base.replace(/\/+$/, ""),
    process.env.AGENT_API_TOKEN?.trim() || null,
  );
}

export function agentStatus(): { configured: boolean; label: string } {
  const configured = Boolean(process.env.AGENT_API_BASE_URL?.trim());
  return {
    configured,
    label: configured ? "临床 AI Agent 已配置" : "临床 AI Agent 未配置（规则解释可用）",
  };
}
