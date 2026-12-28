/**
 * Mock 统一登记：所有演示数据生成入口集中在此声明来源与口径。
 * 结构与正式接口一致（同一适配器接口/同一临床引擎），
 * 页面与 API 必须带 DEMO 标识，禁止冒充真实临床数据。
 * 真实模式错误不得回退到任何 Mock 生成器。
 */
export const MOCK_SOURCES = [
  { id: "seed", label: "DEMO 种子患者与时序", entry: "lib/seed.ts", origin: "demo" },
  { id: "workspace-derived", label: "DEMO 工作台派生（检验/检查/出入量）", entry: "lib/workspace-data.ts", origin: "demo" },
  { id: "quality-demo", label: "DEMO 质控派生（非正式统计）", entry: "lib/quality-adapter.ts#buildDemoQuality", origin: "demo" },
  { id: "nutrition-respiratory-demo", label: "DEMO 营养/呼吸派生（NRS2002/达标趋势/耐受/通气参数/SBT全项/气道/VAP）", entry: "lib/nutrition-respiratory.ts", origin: "demo" },
  { id: "department-demo", label: "DEMO 科室流量派生", entry: "lib/department-stats.ts", origin: "demo" },
  { id: "realtime-demo", label: "DEMO 实时推送模拟", entry: "lib/realtime.ts", origin: "demo" },
  { id: "ai-template-demo", label: "DEMO AI 模板生成（非大模型）", entry: "lib/ai-features.ts", origin: "demo" },
  { id: "alert-local-rule", label: "本地规则预警（仅演示/历史回放/接口404降级）", entry: "lib/repository.ts", origin: "local-rule" },
] as const;
export type MockSourceId = (typeof MOCK_SOURCES)[number]["id"];
