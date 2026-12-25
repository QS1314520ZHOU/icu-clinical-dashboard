# 六仓库架构审计（只读源码审计）

审计方式：只读阅读源码，未修改、未运行任何对照仓库代码；critical-care-alert-platform
仅纯文本阅读。未抄录真实地址/账号/密码。未核实项明确标注。既有五仓库结论见
REUSE_AUDIT.md，本文补入 icu-quality-dashboard 并给出最终定位。

## 1. icu-clinical-dashboard（主项目）
- 栈：Next.js 15 + React 19 + TypeScript + Tailwind；官方 `mongodb` driver（Prisma 已移除、禁止引入）。
- 结构：`app/`（总览/患者/预警/回放 + `app/api/*` BFF）、`components/`、`lib/`
  （clinical-engine/sofa/sepsis/infection/early-warning 本地规则、adapters 三种真实模式、
  identity 身份映射、mongo/mongo-schema/mongo-repository、agent 接口层、alert-store）。
- DB：MongoDB 演示/真实分库，八集合（patients/icu_stays/observations/interventions/
  scores/alerts/alert_audit/identity_mappings）；未配置演示落盘文件。
- 规则：本地 SOFA/qSOFA/感染配对/趋势规则仅演示回放；真实正式判定认 Java 后端。
- 状态：演示可运行（种子 12 床）；真实模式契约 fixture 验证，未真实联调；Mongo 未真实连通验证。
- **定位：保留为平台展示层 + BFF，不建第二套临床后端。**

## 2. icu-sepsis-intelligence（Java 临床服务）
- 栈：Spring Boot 2.7.18 + Spring Security + MongoDB；Angular 前端（`frontend/src/pages`，
  六工作区，iframe 嵌入宿主 postMessage 传患者上下文）。
- 后端包 `backend/src/main/java/org/icu/sepsis/`：`api`（ApiController/Views/Envelope）、
  `application`（QueryService/WorkflowService/Store）、`sepsis`（SepsisAssessmentService、
  Icu05Rules/Icu05Service、Icu05CaseReview/Override 人工复核、MewsScreening）、
  `alerting`（ScreeningAlertService、WardPriorityService/Controller）、
  `deterioration`（DeteriorationService/DataQualityService/HourlyUrineAssessment）、
  `ai`（AiController/AiAssistService/KnowledgeBase/AiPrivacyGuard/CitationEvidenceGuard）、
  `integration`（ClinicalDataProvider 及 Mongo/SmartCare/Research 实现、Icu05SourceReader）、
  `embed`（EmbedBearerFilter 嵌入令牌）、`notes`（病程文书）、`prediction`
  （RiskModelProvider/UnavailableRiskModelProvider，模型未就绪）、`quality`
  （Icu05BoardService、QualityReportController）、`timeline`、`research`。
- API：`/api/v1` 全需认证（Basic 三角色 DOCTOR/NURSE/QUALITY 或 Bearer 嵌入令牌）；
  患者/时序/预警/复核（幂等键+乐观锁）/sepsis-assessment/icu05-bundle/ward-priority/
  icu05-board/models/status/ai 问答。细节与缺陷（GET 副作用、无 SOFA 接口、字段缺失）见 JAVA_API.md。
- **定位：真实模式临床判定与预警权威，API 调用；其 Angular 前端继续独立（宿主嵌入），不迁移。**

## 3. patient_card（卡片与科室概览）
- 栈：Spring Boot 2.5.6 + MongoDB + JDBC/MySQL；Angular 前端（patient-card 组件）+ 静态大屏。
- 后端 `com.patientcard.patient_card_backend`：controller（Patient/Overview/Handover/
  DepartmentGroupMapping）、service（PatientRisk/CardDetail/CardFluid/CardSupport/
  VteAssessment/DeptOverview/AdmissionTypeFlags）、model/overview 快照模型、handover 交班。
- API：`/api/patients/dashboard/{deptCode}`、config-beds、by-dept、`/api/v1/icu-overview*`、
  `/api/handover/*`。鉴权未核实（代码注释自认联调项）。
- 数据：SmartCare Mongo patient/score/deviceBind；MySQL 用途仅 DeptOverviewService 引用（未深核）。
- **定位：卡片字段/床位配置补充源，API 调用；交班继续独立。**

## 4. icu-alert-system（SmartCare AI 协同平台）
- 栈：Vue 3 + Vite + Pinia + Ant Design Vue + ECharts；Python FastAPI 后端
  （`backend/app/main.py`，routers 30+：alerts/patients/monitoring/quality/ai/handover/
  mobile/research 等）、`alert_engine/` 大量 scanner/predictor、`clinical_core/scoring`、
  `data_adapters/`、`ws` 实时推送；MongoDB（AsyncMongoClient）。
- 规模最大、功能最全（角色首页/患者总览/详情/交接班/指挥大屏/病种中心/科研/移动端），
  但与 Java 后端在评分/预警/AI 上大面积重叠；部署与鉴权口径本轮未逐项核实。
- 前端已知问题：硬编码颜色多套 token 并存（见记忆记录，未在本轮复核计数）。
- **定位：继续独立运行；评分/扫描器仅参考，不作主项目后端，避免三处评分权威。**

## 5. critical-care-alert-platform（领域核心，纯文本审计）
- 栈：Python 3.11+ FastAPI + Pydantic v2 + SQLAlchemy async/Alembic/PostgreSQL；Vue 前端 + `src/ccalert/web` 静态页。
- 结构：`domain/`（alert_state_machine、scoring、ai_decision、rbac、tenant_context、
  data_quality、device、medication 等）、`application/`、`api/`（40+ router）、
  `ports/`（只读数据源协议）、`infra/`、`demo/`。
- 事实（承 REUSE_AUDIT 第三轮 + 本轮目录核实）：无真实鉴权（Demo 头）、无 SmartCare/Mongo
  适配器实现、无脓毒症/Bundle 判定、AI 只有台账无推理、PostgreSQL 与 Mongo 定版冲突。
- 价值：评分治理（规则包版本/批准门禁/金标准）、评估时间不用未来数据、身份交叉表与
  数据质量文档口径值得借鉴。
- **定位：继续独立（全院危重症方向）；仅移植口径，不接入、不合并。**

## 6. icu-quality-dashboard（质控指标与 ICU-05 原版规则）
- 栈：Python FastAPI（`icu-quality-backend/main.py` 约 4200 行、`db.py` 约 7600 行、
  pymongo 直连 SmartCare/DataCenter Mongo）+ Vue 前端（`icu-quality-dashboard/src`：
  Dashboard/Cockpit/StatusConfig，BundleDetail/SofaScorePanel 等组件）；另有
  scheduler 定时汇总、report_export、ai_analyzer/llm_client。
- API（main.py）：`/api/indicators`、`/api/indicators/list`、`/api/indicators/{code}/trend|detail|exclusions`、
  `/api/dashboard/command-center`、`/api/threshold-config`、`/api/ai/analyze`、`/api/export/report-values`。
  **未见鉴权依赖（grep 无 auth/token 校验）——按无鉴权对待，不可浏览器直连。**
- 指标：ICU-01…多项（summary.py `_compute_icuXX`），汇总存聚合分子分母，明细可下钻、人工排除、阈值配置。

### ICU-05 Bundle V3 核实（重点）
- **原版实现**：`icu-quality-backend/scoring/bundle_engine.py`（纯函数，三态 True/False/None，
  S1–S4/I1–I3/K1–K2/A1/B1–B3/C1–C3），配置在 `config/bundle_rules.py`
  （BUNDLE_ENGINE=compare、SHOCK_RULE=s3、INFECTION_GATE=on、AB_PICK、FLUID_SCOPE、
  医院变体 default/cg 等开关）；候选分级 `scoring/candidate_engine.py` +
  `config/candidate_rules.py`（CANDIDATE_RULE_VERSION=1.1.0）；SOFA 桥 `scoring/sofa_bridge.py`
  （classic + SOFA-2）。需求源：仓库根 `ICU-05 感染性休克 Bundle 自动判定 · 需求文档 v3.html`。
- **调用链**：`db.py:get_bundle_data_v2 → judge_bundle_v3_for_patient`（唯一计算 candidate_info）
  → `summary.py:_compute_icu05`（分母/分子/排除/影子指标）→ `main.py` 指标 API；
  启动时 `main.py:_inject_vaso_wide_labels` 从药物字典注入血管活性药集合（空集抛错防分母恒 0）。
- **pending_review 口径（与任务前提冲突，须决策）**：`config/candidate_rules.py` 现值
  `CANDIDATE_ENGINE_MODE="active"`。active 下 `summary.py:_compute_icu05` 与 `db.py` 均以
  `candidate_status != "not_candidate"` 为正式分母，**pending_review 计入正式分母**；
  仅 shadow 模式正式分母用 `septic_shock_confirmed`（s3：K2 或 K1∧MAP<70），
  pending_review 只进影子计数。任务书口径「pending_review 不进正式分母」与现行代码不一致，
  见 KNOWN_ISSUES_BACKLOG K-01，未决前主项目不展示其正式分母。
- **Java 移植版**：icu-sepsis-intelligence `sepsis/Icu05Rules.java`
  （RULE_VERSION=`ICU-05 v3-local-k1-max-20261106`，注释自述移植自 quality-dashboard
  需求 v3 + bundle_engine.py），经 `Icu05Service` + `integration/Icu05SourceReader`
  供 `GET /api/v1/patients/{id}/icu05-bundle` 与 `quality/Icu05BoardService`；
  含本地偏离（如 MAP_LOW=65，而 Python s3 用 MAP<70、S3 为 MAP<70），且 K1 窗口
  `K1WindowComparison` 自标 confirmed=false/qualityUse=false。另有人工复核/覆盖
  （Icu05CaseReviewService/Icu05OverrideService，校验 ruleVersion+t0 一致才生效）。
- **结论**：规则**需求源**唯一 = quality-dashboard v3 文档 + bundle_engine/config；
  但**运行实现有两套且口径已分叉**（阈值、候选分级、pending_review 分母）。
  主项目消费方式：患者级 Bundle 时间线用 Java 接口（带 ruleVersion 展示）；
  科室正式完成率在 K-01 决策与两套对账完成前不接入、不自算。长期应定一套为
  正式规则服务（建议以 quality-dashboard 规则源为准做版本化发布，Java 版对齐或退役），
  前端永不重算分母。
- **定位：保留独立质控服务；主项目服务端转发/API 调用（加鉴权审计），不迁移代码。**

## 能力矩阵（●有 ○部分/未核实 —无）

| 能力 | dashboard | sepsis-java | patient_card | alert-system | ccap | quality |
|---|---|---|---|---|---|---|
| 患者总览/卡片 | ● | ○ | ● | ● | ○ | — |
| 时序观测 | ○(适配) | ● | — | ● | ○(ports) | ○ |
| SOFA/qSOFA | ●演示 | ○ | ○ | ● | ● | ●(+SOFA-2) |
| 脓毒症判定 | ●演示 | ● | — | ○ | — | ●候选 |
| ICU-05 Bundle | ○展示 | ●移植 | — | ○ | — | ●原版 |
| 预警处置闭环 | ○ | ● | — | ● | ○ | — |
| 质控指标 | — | ○ | ○ | ● | ○ | ● |
| AI 问答/RAG | ○接口层 | ● | ○交班 | ● | ○台账 | ○分析 |
| ML 模型 | — | —未就绪 | — | ○未核实 | — | — |
| 鉴权/RBAC | ○转发 | ● | ○未核实 | ○未核实 | —Demo | —未见 |
| 交班 | — | ○ | ● | ● | ○ | — |

## 重复实现与循环依赖
- 评分四处（dashboard TS / alert-system Python / ccap Python / quality Python）+ Java 规则；
  ICU-05 两处；预警状态机三处。靠「单一权威」约定治理，不靠合并代码。
- 无代码级循环依赖（仓库间仅 HTTP/口径借鉴）；风险在口径分叉而非调用环。

## 最终定位汇总
dashboard=展示层保留；sepsis-java=临床判定 API 服务；patient_card=卡片补充 API；
quality=质控独立服务（规则源）；alert-system/ccap=继续独立、仅参考。不强行合并。
