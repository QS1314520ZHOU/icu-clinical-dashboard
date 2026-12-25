# 下一阶段页面路线图（2026-12-25 已验收校准）

> 状态口径：`已存在` = main `33025fa` 代码中已有页面（本轮只读核实）；
> `本阶段计划` = 本阶段拟建/拟改，**完成情况已于 2026-12-25 验收校准，见 PHASE_NEXT_ACCEPTANCE.md**；
> `后续` = 本阶段不做。数据模式：演示（种子/Mongo 演示库）与真实（Java 后端）
> 严格隔离，real 未配置 503 不回退种子（见 ARCHITECTURE.md）。

## 现有页面（已核实）

| 路由 | 文件 | 内容 |
|---|---|---|
| `/` | `app/page.tsx` + `components/OverviewBoard.tsx` | 多床位风险总览（patient_card 卡片骨架、空床卡、异常突出） |
| `/patients/[id]` | `app/patients/[id]/page.tsx` | 患者详情（趋势、SOFA/qSOFA、后端 sepsis-assessment/icu05-bundle 权威展示） |
| `/alerts` | `app/alerts/` + `components/AlertsBoard.tsx` | 预警中心（处置回写/演示落盘） |
| `/replay` | `app/replay/` + `components/ReplayBoard.tsx` | 时间回放（演示相对小时） |
| API | `app/api/{patients,alerts,replay,datasource,agent}/route.ts` | BFF 转发与适配器 |

## 本阶段计划页面清单（按优先级）

### P0 总览增强（`/`）
- 科室截面统一 asOf 显示、数据时效/质量计数（dataQuality）提示、ward-priority 队列带。
- 空床床号精确化：接 patient_card `GET /api/patients/config-beds/{deptCode}`（未联调，见 backlog）。
- 筛选：风险等级/器官支持/预警状态；排序口径单一（后端优先级优先，本地仅演示）。

### P0 患者工作台（`/patients/[id]` 扩展为页签）
计划页签（优先级序）：概览 / 多参数监护趋势 / 检验检查 / 器官评估（SOFA 六项证据）/
脓毒症专科（后端 assessment + ICU-05 Bundle 时间线）/ 预警与处置 / AI 工作台入口。
其余页签（用药、管路、护理评估、VTE、营养、转科交接、病程文书、时间轴回放）
列为 P1/P2，依赖后端字段补齐（年龄/性别/诊断/升压药剂量/呼吸支持时序当前缺失，
见 JAVA_API.md），缺失时显示未知不编造。

### P1 预警中心增强（`/alerts`）
- 按 kind/severity/status 筛选、处置历史（后端 history）、409 冲突刷新重试提示、
  增量轮询角标（移植 surgery-mobile since 协议，见 REUSE_AUDIT.md 补充参考）。

### P1 ICU-05 质控页（新建，计划）
- 只消费规则源结果（见 SIX_REPOSITORY_ARCHITECTURE_AUDIT.md ICU-05 结论），
  前端不重算分母；展示 1h/3h/6h 完成率、pending_review 单列计数、规则版本。
- 数据来源二选一待定：Java `GET /api/v1/quality/icu05-board`（已核实存在于
  `api/ApiController.java`）或 quality-dashboard 指标 API 服务端转发（无鉴权核实，
  不可浏览器直连）。**口径冲突未决前不展示正式分母**（见 backlog K-01）。

### P1 AI 工作台（计划）
- 接 Java `POST /api/v1/patients/{id}/ai/ask`（`ai/AiController.java`），带引用展示；
  未配置禁用。LLM 回答标注 AI 生成，不冒充 ML 预测（见 AI_ML_AGENT_ARCHITECTURE.md）。

### P2 科室分析 / 时间轴回放增强
- 科室趋势、Bundle 漏斗、预警处置 SLA；回放保留演示相对小时，真实模式用 asOf 截面。

## 完成情况

| 项 | 状态 |
|---|---|
| 现有四页 + API | 已存在（main 33025fa） |
| 本阶段 P0/P1/P2 | **已完成**：总览增强/患者工作台15页签/monitor/labs/organ/sepsis/risk/alerts增强/ai/quality/timeline/department 均已上线演示模式，121 测试与构建通过 |
| 真实联调 | 未完成（无医院接口/令牌） |

## 后续（本阶段不做）
模型预测上线（models/status 恒未就绪）、设备波形、移动端、跨院区多租户。
