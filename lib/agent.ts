/**
 * 临床 AI Agent 兼容层：统一走 lib/ai-provider.ts 的 Provider 框架。
 * 保留既有 AgentClient/agentStatus 导出供页面与旧调用方使用；
 * 未配置时明确禁用、不生成假结果，规则解释不冒充 AI。
 */
import {
  AiNotConfiguredError, getAiProvider, type AiRequest, type AiResult,
} from "./ai-provider";

export type AgentRequest = AiRequest;
export type AgentResponse = AiResult;

export interface AgentClient {
  readonly configured: boolean;
  ask(request: AgentRequest): Promise<AgentResponse>;
}

export class AgentNotConfiguredError extends Error {
  constructor() {
    super("AI 未开通（AI_ENABLED/AI_BASE_URL/AI_MODEL/AI_API_KEY 或旧 AGENT_API_BASE_URL 未配置），不生成假结果");
    this.name = "AgentNotConfiguredError";
  }
}

export function getAgentClient(): AgentClient {
  const provider = getAiProvider();
  return {
    configured: provider.status().configured,
    async ask(request: AgentRequest): Promise<AgentResponse> {
      try {
        return await provider.ask(request);
      } catch (error) {
        if (error instanceof AiNotConfiguredError) {
          throw new AgentNotConfiguredError();
        }
        throw error;
      }
    },
  };
}

export function agentStatus(): {
  configured: boolean; label: string;
  state: "unconfigured" | "demo" | "ready"; demo: boolean; detail: string;
} {
  const status = getAiProvider().status();
  return {
    configured: status.configured, label: status.label,
    state: status.state, demo: status.demo, detail: status.detail,
  };
}
