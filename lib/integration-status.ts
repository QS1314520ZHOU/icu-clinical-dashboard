/**
 * 联调状态注册表：逐域区分 已真实联通 / 代码完成未联通 / 未实现 /
 * 数据缺失（部分）/ 服务不可用 / 演示。
 *
 * 诚实口径：无医院环境不得声称真实联通。仅当真实模式已配置且本次
 * 探活实际成功（probe="ok"）才标 connected，且注明待医院环境验收；
 * 配置了但未探活一律 code_complete_not_connected。演示模式标 demo，
 * 不冒充真实。文档表见 docs/REAL_DATA_MAPPING.md，与本注册表一致。
 */

export type IntegrationState =
  | "connected" // 已连接（探活成功，待医院环境验收）
  | "code_complete_not_connected" // 代码完成未联通
  | "not_implemented" // 未实现
  | "data_missing" // 已连接但部分数据缺失
  | "service_unavailable" // 服务不可用/未配置
  | "demo"; // 演示数据

export const INTEGRATION_STATE_LABEL: Record<IntegrationState, string> = {
  connected: "已连接（待医院环境验收）",
  code_complete_not_connected: "代码完成，未真实联通",
  not_implemented: "未实现",
  data_missing: "部分数据缺失",
  service_unavailable: "服务不可用/未配置",
  demo: "演示数据（DEMO）",
};

type Implementation = "implemented" | "partial" | "not_implemented";
type Dependency = "clinical" | "quality" | "none";

interface IntegrationDef {
  key: string;
  label: string;
  upstream: string;
  endpoint: string;
  implementation: Implementation;
  dependency: Dependency;
  note: string;
}

/** 逐域注册表（与 docs/REAL_DATA_MAPPING.md 联调状态表一致，改一处同步另一处） */
export const INTEGRATION_DEFS: IntegrationDef[] = [
  {
    key: "patient-list", label: "患者列表",
    upstream: "icu-sepsis-intelligence Java / patient_card",
    endpoint: "GET /api/v1/patients（分页）或 GET /api/patients/dashboard/{deptCode}",
    implementation: "implemented", dependency: "clinical",
    note: "Java 视图无年龄/性别/诊断/住院号/责任医生，缺失显示未知",
  },
  {
    key: "patient-detail", label: "患者详情",
    upstream: "icu-sepsis-intelligence Java",
    endpoint: "患者列表 + clinical-data + sepsis-assessment/icu05-bundle 装配",
    implementation: "partial", dependency: "clinical",
    note: "无单患者详情接口；历史住院无法指定 encounterId 查询",
  },
  {
    key: "vitals", label: "生命体征",
    upstream: "icu-sepsis-intelligence Java clinical-data",
    endpoint: "GET /api/v1/patients/{id}/clinical-data?hours=72",
    implementation: "implemented", dependency: "clinical",
    note: "HR/SBP/DBP/MAP/RR/SPO2/TEMP/GCS 及 IBP/NIBP 通道变体",
  },
  {
    key: "labs-trend", label: "检验趋势",
    upstream: "icu-sepsis-intelligence Java clinical-data",
    endpoint: "同 clinical-data（LACTATE 等参数编码）",
    implementation: "partial", dependency: "clinical",
    note: "上游实际编码以乳酸为主；肌酐/胆红素/血小板编码待确认，缺项不补造",
  },
  {
    key: "fluid-balance", label: "出入量",
    upstream: "待确认（尿量 URINE_OUTPUT 编码存在于上游判定代码）",
    endpoint: "无已证实出入量接口",
    implementation: "partial", dependency: "clinical",
    note: "仅尿量观测可映射（若上游返回）；入量/其他出量未接入，平衡不编造",
  },
  {
    key: "organ", label: "器官评估",
    upstream: "本地 SOFA 规则（参考）+ Java 评估证据",
    endpoint: "无 SOFA 自动评分接口（后端仅人工 experimentalSofa）",
    implementation: "partial", dependency: "clinical",
    note: "真实模式本地 SOFA 因缺项必然不完整，只作参考不冒充权威",
  },
  {
    key: "icu05-bundle", label: "ICU-05 Bundle（患者级）",
    upstream: "icu-sepsis-intelligence Java",
    endpoint: "GET /api/v1/patients/{id}/icu05-bundle",
    implementation: "implemented", dependency: "clinical",
    note: "GET 带落盘副作用按需调用；K1 窗口/补液实际量由 Java 线修复中",
  },
  {
    key: "sepsis", label: "脓毒症评估",
    upstream: "icu-sepsis-intelligence Java",
    endpoint: "GET /api/v1/patients/{id}/sepsis-assessment",
    implementation: "implemented", dependency: "clinical",
    note: "screeningStatus 四态；无 SOFA/感染确诊结论，insufficient_data 不可评估",
  },
  {
    key: "risk-alerts", label: "风险预警",
    upstream: "icu-sepsis-intelligence Java",
    endpoint: "GET /api/v1/alerts + POST /api/v1/alerts/{id}/review + ward-priority + models/status",
    implementation: "implemented", dependency: "clinical",
    note: "处置需 DOCTOR 角色+幂等键+expectedVersion；模型恒未就绪标不可用",
  },
  {
    key: "quality-stats", label: "质控统计（ICU-05 正式）",
    upstream: "icu-quality-dashboard 规则源",
    endpoint: "GET /api/indicators/list、/{code}/detail、/{code}/trend（服务端转发）",
    implementation: "implemented", dependency: "quality",
    note: "严格口径透传字段对齐中；分项不全抑制完成率，pending 单列",
  },
  {
    key: "timeline", label: "时间轴/回放",
    upstream: "clinical-data 时序 + 预警时间装配",
    endpoint: "无专用时间轴接口（本地装配）",
    implementation: "partial", dependency: "clinical",
    note: "真实模式仅 72h 时序窗口；评估无 asOf 入参，截面以响应 asOf 标注",
  },
  {
    key: "orders-execution", label: "医嘱执行",
    upstream: "待确认（quality 内部读 VI_ICU_ZYYZ，未对 dashboard 暴露接口）",
    endpoint: "无已证实接口",
    implementation: "not_implemented", dependency: "none",
    note: "医嘱≠执行；抗生素/培养/补液执行量待上游接口与口径确认",
  },
  {
    key: "nursing-records", label: "护理记录",
    upstream: "待确认（SmartCare bedside 集合为 quality 内部数据源）",
    endpoint: "无已证实接口",
    implementation: "not_implemented", dependency: "none",
    note: "护理逐字段映射待现场确认，不编造集合/字段",
  },
];

export interface IntegrationItem {
  key: string;
  label: string;
  state: IntegrationState;
  stateLabel: string;
  upstream: string;
  endpoint: string;
  note: string;
}

export interface IntegrationContext {
  mode: "demo" | "real" | "invalid";
  /** CLINICAL_API_BASE_URL 是否配置（不回显地址） */
  clinicalConfigured: boolean;
  /** QUALITY_API_BASE_URL 是否配置（不回显地址） */
  qualityConfigured: boolean;
  /** 本次探活结果：ok=真实后端实际响应；fail=连接失败；unknown=未探活 */
  clinicalProbe?: "ok" | "fail" | "unknown";
  qualityProbe?: "ok" | "fail" | "unknown";
}

export function buildIntegrationStatus(ctx: IntegrationContext): IntegrationItem[] {
  return INTEGRATION_DEFS.map((def) => {
    let state: IntegrationState;
    if (ctx.mode === "demo") {
      state = "demo";
    } else if (ctx.mode === "invalid") {
      state = "service_unavailable";
    } else if (def.implementation === "not_implemented") {
      state = "not_implemented";
    } else {
      const configured = def.dependency === "quality"
        ? ctx.qualityConfigured : ctx.clinicalConfigured;
      const probe = def.dependency === "quality"
        ? ctx.qualityProbe : ctx.clinicalProbe;
      if (!configured || probe === "fail") state = "service_unavailable";
      else if (probe === "ok") {
        state = def.implementation === "partial" ? "data_missing" : "connected";
      } else state = "code_complete_not_connected";
    }
    return {
      key: def.key, label: def.label, state,
      stateLabel: INTEGRATION_STATE_LABEL[state],
      upstream: def.upstream, endpoint: def.endpoint, note: def.note,
    };
  });
}
