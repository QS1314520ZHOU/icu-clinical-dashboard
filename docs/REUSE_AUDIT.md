# 复用审计（第二轮初版，第三轮补齐五仓库）

原定五仓库：icu-alert-system、patient_card、icu-sepsis-intelligence、
critical-care-alert-platform、icu-clinical-dashboard（本项目）。
第二轮指令实际列的是 icu-sepsis-intelligence、icu-alert-system、
icu-survey-form、surgery-mobile 四仓库，后用户追加 patient_card，
因此第二轮审计覆盖了 survey-form/surgery-mobile 却漏了原定的
critical-care-alert-platform。第三轮已补齐 critical-care-alert-platform
（见第 4 节），survey-form/surgery-mobile 降级为补充参考（第 6 节），
不替代原定五仓库。未修改、未运行对照仓库代码。
路径均为各仓库相对路径；未读到的标注「未核实」，不得据此决策。
本文不含任何真实环境地址、账号或密码。

## 结论先行

1. **真实后端首选 icu-sepsis-intelligence Java 服务**：已有患者列表、
   时序观测、预警列表/复核、脓毒症评估、AI 问答、模型状态接口，
   且有角色鉴权。本轮适配器 `CLINICAL_API_KIND=sepsis-java` 已按其
   `/api/v1` 形状实现映射与契约测试（fixture，非真实联调）。
2. **patient_card 提供真实卡片字段与卡片骨架**：总览卡片已适配其骨架；
   适配器 `patient-card` 模式可接其卡片接口（无时序，评分不完整）。
3. **icu-alert-system Python 预警引擎规模大但与 Java 后端功能重叠**，
   且本轮未核实其部署与鉴权，不作为首选后端；评分/扫描器逻辑仅参考。
4. survey-form 指标明细适合未来科室质控页服务端转发（其服务无鉴权，
   不可浏览器直连）；surgery-mobile 的处置闭环与轮询协议已移植模式。

## 1. icu-sepsis-intelligence（Angular + Spring Boot Java）

Java 根：`backend/src/main/java/org/icu/sepsis/`。

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `api/ApiController.java` | `GET /api/v1/patients?search&page&size`、`GET /api/v1/patients/{id}` | 在科患者列表/详情（脱敏 label/bed/department/admittedAt） | 直接调用 | 适配器已映射；年龄/性别/诊断视图未提供，不编造 |
| 同上 | `GET /api/v1/patients/{id}/clinical-data?hours=`（别名 trends） | 时序观测 items（parameterCode/value/unit/eventTime/qualityStatus） | 直接调用 | 适配器按 parameterCode 映射指标、肌酐/胆红素单位换算 |
| 同上 | `GET /api/v1/alerts?status&scope=department`、`GET /api/v1/alerts/{id}`、`GET /api/v1/alerts/{id}/history` | 持久化预警列表与历史 | 直接调用 | scope=department 覆盖全科；适配器已映射 |
| 同上 | `POST /api/v1/alerts/{id}/review`（DOCTOR 角色、Idempotency-Key、expectedVersion） | 预警复核回写（acknowledge/confirm/false_positive 等动作，见 `application/WorkflowService.reviewAlert`） | 直接调用 | 适配器处置回写已按此实现；重开为未处理后端不支持，明确报错 |
| 同上 | `GET /api/v1/patients/{id}/sepsis-assessment`、`GET .../icu05-bundle` | 脓毒症评估与 ICU-05 Bundle 时间线（只读、非诊断） | **已接入**（第三轮） | 详情页展示后端评估为权威，本地规则标注非正式，见 JAVA_API.md |
| 同上 | `GET /api/v1/models/status`、`GET /api/v1/overview`、`GET /api/v1/me` | 模型状态、总览、当前用户角色 | **已接入** models/status（第三轮） | 模型未就绪显示不可用；me 可做鉴权探活 |
| `ai/AiController.java` | `GET /api/v1/ai/status`、`POST /api/v1/patients/{id}/ai/ask`、`POST .../ai/brief`、`GET/POST /api/v1/alerts/{id}/ai` | 临床 AI 问答/摘要/预警解释 | 直接调用（下一步） | 本轮 AgentClient 接口层已备；接此接口时改 AgentClient 实现即可，界面不显示假结果 |
| `ai/AiAssistService.java` | `status()`、`ask(Patient,String,List,String)`、`brief(...)`、`explainAlert(...)` | AI 服务实现（知识库引用、隐私守卫在同包 AiPrivacyGuard/CitationEvidenceGuard） | 仅参考 | Java 内部类，Next.js 经 HTTP 调用，不移植 |
| `alerting/ScreeningAlertService.java`、`alerting/WardPriorityService.java` + `WardPriorityController.java` | `GET /api/v1/quality/ward-priority`、`GET /api/v1/quality/alert-reviews` | 筛查预警生成、病区优先级排序 | **已接入** ward-priority（第三轮） | 总览带后端优先级队列；生成逻辑在后端，不在前端重复 |
| `deterioration/DeteriorationService.java`、`DataQualityService.java`、`HourlyUrineAssessment.java` | `deterioration/DepartmentScreeningController.java`：`GET /api/v1/department-screening/patients`、`GET .../patients/{id}/deterioration` | 恶化评估、数据质量（时效/单位/范围检查）、逐小时尿量 | 直接调用（下一步）/移植口径 | 时效与单位口径已借鉴到本系统 STALE_HOURS 与单位换算 |
| `integration/ClinicalDataProvider.java` | `observations(patientId, encounterId, from, asOf)` | 时序数据提供者接口；实现有 MongoClinicalDataProvider、SmartCareClinicalDataProvider、SmartCareSourceReader、ResearchSourceReader | 仅参考 | 后端内部抽象；真实数据源已在后端收口，前端不直连 Mongo |
| `domain/ClinicalRules.java`、`sepsis/SepsisClinicalRules.java`、`sepsis/SepsisAssessmentService.java` | 临床规则与脓毒症评估 | 规则口径 | 仅参考/对齐 | 与本系统规则并存时须定单一权威，避免双判定；见架构文档 |
| `prediction/RiskModelProvider.java`、`UnavailableRiskModelProvider.java` | 模型提供者接口与未就绪实现 | 动态预测接入点 | 仅参考 | 模型未就绪明确不可用，本系统趋势规则不冒充模型 |
| `api/Views.java`、`api/Envelope.java`、`api/Requests.java` | 视图字段、信封 `{code,message,data}`、Review 请求 | 契约形状 | 直接调用依据 | 适配器 unwrapEnvelope 与字段映射按此实现 |

未核实：部署地址与网络可达性、token 获取方式（宿主嵌入/登录）、
患者视图之外的年龄性别诊断字段、血管活性药剂量与呼吸支持干预的
时序接口（观测 parameterCode 未见剂量类编码，适配器按未知处理）。

## 2. patient_card（Spring Boot + Angular + 静态大屏）

Java 根：`backend/src/main/java/com/patientcard/patient_card_backend/`，下表路径相对此根。

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `frontend/src/app/patient-card/patient-card.component.html/.css/.ts` | 卡片骨架：card-top 床号/姓名/入科天数、头像+性别徽章+年龄、详情列表、底部标签行（新/术/VTE/管/疮/养/转）、空床形态 | 总览卡片信息层级 | **已适配** | 本轮 OverviewBoard 按此骨架重做，生命体征只突出异常 |
| `backend/src/main/resources/static/assets/*.png` | 年龄段头像（young/adult/elderly 等 × 男女） | 头像资源 | **已复制缩放副本** | 来源为用户自有仓库 patient_card assets，本地副本在 `public/avatars/`（160px），不外链；许可随该仓库，商用前需确认素材来源 |
| `controller/PatientController.java` | `GET /api/patients/dashboard/{deptCode}` | 科室在科患者卡片（SmartCare patient 集合，status=admitted，风险/支持/液体 enrich） | 直接调用 | 适配器 patient-card 模式已映射；含诊疗号/责任医生/标签，无时序 |
| 同上 | `GET /api/patients/config-beds/{deptCode}`、`GET /api/patients/by-dept/{deptCode}` | 床位配置（空床判定）、按科室患者 | 直接调用（下一步） | 空床床号可由此精确显示，本轮先按总床位-占用显示空床卡 |
| `controller/OverviewController.java` | `GET /api/v1/icu-overview?deptCode=`、`GET .../context/{deptCode}`、`GET .../snapshots/{id}/metrics/{key}/items`、`GET .../patients/{id}/handover` | 科室概览快照、指标下钻、交班详情 | 直接调用（下一步） | 快照口径与本系统总览重叠，接入前定单一数据源；鉴权为联调项（代码注释自认） |
| `service/PatientRiskService.java`、`CardDetailService.java`、`CardFluidService.java`、`CardSupportService.java`、`VteAssessmentService.java`、`AdmissionTypeFlags.java` | 风险标签、卡片详情、液体、器官支持、VTE、新/术/转标记 | 标签计算 | 仅参考（后端已算） | 前端只展示标签，不重复计算 |
| `model/overview/OverviewPatient.java` 等 | OverviewPatient/BedSlot/MetricValue/TubeChip/IsolationTag 字段（含 sofa/apacheII/vasoactive/ventilator 等） | 概览患者字段 | 映射参考 | 字段丰富但属大屏快照模型，与本系统时序模型不同构 |
| `model/patient/Patient.java` | id/hisPid/patientId/mrn/hisBed/bedDoctor/clinicalDiagnosis/icuAdmissionTime 等 | 身份与卡片字段 | 映射依据 | 电话/身份证等隐私字段默认不展示、不映射 |
| `handover/HandoverController.java` | `GET /api/handover/snapshot`、`POST /api/handover/generate`、`POST /api/handover/trends` | 交班快照/生成/趋势 | 仅参考 | 交班业务与监护仪表盘相邻，本轮不接 |

未核实：部署与鉴权、score/deviceBind 集合的完整字段与时序可用性、
静态大屏与 Angular 版字段差异细节。配置含真实环境信息，未抄录。

## 3. icu-alert-system（Vue + Python，只读代码）

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `backend/app/clinical_core/scoring/calculators/{sofa,qsofa,sofa2,aki,gcs,mews,news2,common}.py`、`scoring/missing_policy.py` | SOFA/qSOFA 计算与缺失策略 | 评分口径对照 | 仅参考 | 与本系统及 Java 后端三处评分并存，须定单一权威；不移植 Python 逻辑进 Next.js |
| `backend/app/alert_engine/`（大量 scanner/predictor） | 预警扫描器与预测器 | 预警规则思路 | 仅参考 | 规模大、与 Java 筛查预警重叠；部署/鉴权/数据口径未核实，不作为后端首选 |
| `backend/app/data_adapters/`、`monitoring/`、`models/` | 数据适配、监护、模型 | 适配思路 | 仅参考 | 未逐项核实接口形状，不得据此决策 |
| `backend/app/routers/admin.py` 等 | `/api/admin/*` 运行时配置、规则校准、模型统计 | 运营配置 | 不复用 | 与仪表盘展示无关 |

未核实：全部 HTTP 接口清单、鉴权、预警持久化与处置回写、模型服务
可用性。本轮不依赖该仓库。

## 4. critical-care-alert-platform（Python FastAPI，第三轮补齐）

审计方式：本地克隆不完整，改用 `gh api` 读 GitHub 仓库
（master）全树（779 个条目）并抽读 README、pyproject、
`api/{app,evaluation_router,patient_router,monitoring_router,
ai_decision_router,infection_router,scoring_rule_router,deps}.py`、
`application/{evaluation_service,event_generation_service,
monitoring_query_service,ai_decision_service,lifecycle_service}.py`、
`domain/scoring/*`、`domain/units/*`、`ports/*` 等关键文件；
未运行其代码。定位为从 icu-alert-system 拆分的全院危重症早期
预警与处置平台领域核心（Python 3.11+、FastAPI、Pydantic v2、
SQLAlchemy async + Alembic/PostgreSQL、Vue 前端与静态页双份）。
关键事实：无真实鉴权（仅 Demo 请求头，非 Demo 模式返回 401）；
数据接入只有 ports 协议、无 SmartCare/Mongo 适配器实现；
全仓无 sepsis 脓毒症判定/Bundle；AI 只有模型台账与人工确认
工作流、无推理实现；存储 PostgreSQL/内存与 Mongo 定版冲突。

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `src/ccalert/api/evaluation_router.py`、`application/evaluation_service.py` | `POST /api/v1/encounters/{id}/evaluate`、`EvaluationService`（未来数据排除、输入快照哈希、证据/缺失清单） | 带 evaluation_time 的评分评估、ScoreVariant、MissingDataPolicy | 仅参考/移植口径 | 评估时间与缺失策略口径与本轮 asOf/缺失不伪造一致；但与 Java 评估权威重叠，接入会形成双判定 |
| `domain/scoring/calculators/{sofa,sofa2,qsofa,news2,mews}.py`、`scoring/{score_result,missing_policy,sofa_router}.py`、`api/scoring_rule_router.py` | 评分计算器、规则包版本化与临床批准门禁、金标准病例 | 评分治理 | 仅参考 | 未批准规则包拒绝生产执行的门禁值得借鉴；不引入第四套评分权威 |
| `domain/ai_decision.py`、`application/ai_decision_service.py`、`api/ai_decision_router.py` | 模型注册/推理登记/人工确认/降级记录 | AI 治理台账 | 仅参考 | 无推理实现，不能作 AgentClient 来源 |
| `ports/{patient,observation,identity_resolver,medication,device,location}_source.py` | 只读数据端口协议 | 适配器接口形状 | 仅参考 | 无具体适配器实现，真实数据仍靠手工录入/导入/演示场景 |
| `src/ccalert/domain/scoring/`、`docs/scoring/`、`docs/adr/019–022` | 经典 SOFA 与 SOFA-2 并行、版本显式 | SOFA 版本化口径 | 仅参考 | 本系统 SOFA 为经典版；引入 SOFA-2 须单独立项核对规则，不混算 |
| `src/ccalert/domain/alert_state_machine.py`、`event_generation/` | 告警状态机、去重/严重度映射策略 | 预警生命周期与降噪 | 仅参考 | Java 后端已有预警状态机与复核闭环，前端不重复实现 |
| `src/ccalert/api/router.py`、`patient_router.py`、`monitoring_router.py` | `/api/v1/risk-patients`、`/risk-events/*` 签收/评估/解除、患者与住院管理 | 风险事件处置接口形状 | 仅参考 | API_MATRIX 自标 Auth 为 Demo，生产鉴权未核实；不作为真实后端 |
| `docs/data-inventory/`（canonical-field-mapping、identity-crosswalk、time-semantics、data-quality-rules） | 字段映射、身份交叉表、时间语义、数据质量规则 | 映射与质量口径 | 移植口径 | 与本轮身份映射/单位/质量计数方向一致，可作联调核对清单 |
| `docs/adr/007/008/010` | 适配器端口与只读源、单位归一化、评估时间不用未来数据 | 架构原则 | 已借鉴 | 本轮未来时间剔除、单位换算集中、源只读与此一致 |

未核实：部署与生产鉴权（API_MATRIX 标 Demo）、真实数据接入完成度、
模型服务可用性、与 Java 后端的数据口径差异。本轮不依赖该仓库，
不作为真实后端候选，避免与 Java 评估双权威。

## 5. icu-clinical-dashboard（本项目）

Next.js 前端 + 临床引擎 + 适配器层。复用决策：页面与卡片骨架保留，
本地规则只作演示/回放，真实正式判定认 Java 后端（见 JAVA_API.md）；
MongoDB 只存本系统审计镜像与演示持久化，不重复存临床权威数据。

## 6. 补充参考：icu-survey-form（Spring Boot + Angular）

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `backend/src/main/java/com/icu/survey/web/SurveyController.java` | `GET /api/survey-form/indicator/{code}/detail`、`PUT .../algorithm`、`POST .../confirm` | 质控指标下钻、算法参数、病人清单确认 | 直接调用（服务端转发，下一步质控页） | 服务无鉴权，浏览器不可直连；参数未驱动检索、科室未过滤等缺陷须知（见审计记录） |
| `service/IndicatorDetailService.java` | `loadPatients/apacheHighPatients` | SmartCare patient+score 队列口径、mrn 去重 | 移植口径 | 患者标识关系 patient._id ↔ score.pid 的证据 |
| `service/IndicatorSummaryRepository.java` | SmartCare icu_monthly_summary/department 读取 | 预聚合指标口径 | 移植口径 | 质控页直连时须同口径 |

未核实：后端未编译验证、其余指标病人清单是否接通、部署与鉴权。

### surgery-mobile（Angular + Spring Boot）

| 路径 | 类/接口 | 可复用内容 | 方式 | 理由 |
| --- | --- | --- | --- | --- |
| `service/StaffExtrasService.java` | `claimNotification/transferNotification/processNotification` | 认领/转交/处理 CAS 状态机、幂等、审计 | 移植模式 | 预警处置闭环参考；本轮演示落盘+审计已按此思路 |
| `service/RealtimeEventService.java` + `web-staff/src/app/core/realtime.service.ts` | `GET /api/staff/events?since=` + 前端轮询基线/退避/角标 | 增量轮询协议 | 移植模式（下一步） | 预警实时提示可套此协议，无 WebSocket 依赖 |
| `service/StaffService.java`、`security/SessionExpiry.java` | opaque token 会话、过期 fail-closed | 鉴权传递模式 | 移植模式 | RBAC 缺失自认，岗位分级须自建 |
| `config/ReadOnlyMongoTemplate.java` | 源库只读、自有库写入隔离 | 数据边界 | 移植模式 | 真实接入时临床源库只读、处置写自有库 |
| 平台适配（Wecom/Dingtalk/Wechat） | 免登+绑定票据+推送骨架 | 外推通道 | 暂缓 | 未真实联调，需院方参数 |

未核实：平台免登/推送未真实联调、RBAC 岗位分级缺失、部署形态。

## 落到本轮的决策

- 适配器三种真实模式：`sepsis-java`（首选）、`patient-card`（卡片字段）、
  `clinical`（本系统数据集契约，待后端补齐时用）。
- 评分权威（第三轮定版）：演示/回放由本系统引擎算；真实模式正式
  脓毒症判定只认 Java 后端 sepsis-assessment，本地规则标注非正式，
  禁止双判定。不设 critical-care-alert-platform 适配器模式：
  无鉴权、无数据适配器、无脓毒症判定、PG 与 Mongo 定版冲突。
- 不重复开发：AI 问答、指标明细、交班、质控问题单均调用/移植已有实现，
  本轮只做接口层与禁用状态。
