# Java 后端接口核对（第三轮）

来源：实际阅读 `icu-sepsis-intelligence/backend/src/main/java/org/icu/sepsis/`
Controller/Service/DTO/权限代码核对，非文档猜测。未接医院环境，
以下接口均为代码核实 + 契约 fixture 测试，**真实联调未完成**。

## 通用约定

- Envelope：`{code, message, data, traceId, timestamp}`，成功 `code="OK"`
  （`api/Envelope.java`）；错误码见 `api/Errors.java`：401 未授权、
  403 禁止、404 不存在、400 参数错误、409 状态冲突、503 数据源不可用。
- 认证：`/api/**` 全部需认证。HTTP Basic 三角色 `DOCTOR/NURSE/QUALITY`
  或 Bearer 嵌入令牌（`config/SecurityConfig.java`、
  `embed/EmbedBearerFilter.java`）。科室范围由令牌/部署配置决定，
  **服务端无科室参数**，适配器不传科室。dashboard 侧
  `CLINICAL_API_TOKEN` 在 real+sepsis-java 为必填（`/api/**` 全需
  认证，缺令牌探活 401/403 自检报错）；`CLINICAL_DEPT_CODE` 为
  本部署科室编码（宿主授权比对基准，非前端可选范围），real 必填。
- 分页：`page`（0 起，默认 0）、`size`（默认 20，1–100），
  响应 `data={items,total,page,size}`，无 totalPages/游标
  （`application/QueryService.java#page`）。
- 写接口幂等与乐观锁：必须带 `Idempotency-Key` 头
  （正则 `[A-Za-z0-9_-]{8,100}`），请求体含 `expectedVersion`；
  同 key 同请求重放返回当前实体，同 key 不同请求或版本不符返回 409。

## 已接入接口

| 接口 | 用途 | 权限 | 核实文件 |
| --- | --- | --- | --- |
| `GET /api/v1/patients?page&size&search` | 患者分页列表 | 已认证 | `api/ApiController.java`、`application/QueryService.java` |
| `GET /api/v1/patients/{id}/clinical-data?hours=72` | 时序观测 | 已认证+患者范围 | `api/ApiController.java`、`api/Views.java#observation` |
| `GET /api/v1/alerts?scope=department&page&size` | 全科预警分页 | 已认证；患者级令牌需科室读权限 | `api/ApiController.java`、`api/Views.java#alert` |
| `POST /api/v1/alerts/{id}/review` | 预警处置 | **DOCTOR** + 幂等键 + expectedVersion | `application/WorkflowService.java#reviewAlert` |
| `GET /api/v1/patients/{id}/sepsis-assessment` | 脓毒症筛查权威评估 | 已认证+患者范围 | `sepsis/SepsisAssessmentService.java` |
| `GET /api/v1/patients/{id}/icu05-bundle` | ICU-05 Bundle 窗口判定 | 已认证+患者范围 | `sepsis/Icu05Service.java`、`sepsis/Icu05Rules.java` |
| `GET /api/v1/quality/ward-priority` | 科室优先级队列 | DOCTOR/NURSE/QUALITY | `alerting/WardPriorityController.java` |
| `GET /api/v1/models/status` | 模型状态 | 已认证 | `api/ApiController.java#models` |
| `GET /api/v1/quality/icu05-summary?days=7` | ICU-05 严格口径汇总（Java 内算） | 已认证（与临床同令牌） | dashboard `lib/quality-adapter.ts#mapJavaIcu05Summary` 契约 |
| `GET /api/v1/system/health` | Java 健康/身份探活 | 已认证（`/api/**` 全需认证） | dashboard 探活契约：200 且 envelope `code="OK"` 或含 `data` 才算就绪；401/403=令牌问题不算健康；404/5xx/非 JSON/重定向=不可用 |

`icu05-summary` 参数：`days` 整数 1–31（dashboard `QUALITY_DAYS`
钳制，非法回默认 7 并在自检明示）。响应 `data` 关键字段：
`strictDenominator/formalCompleted/formalIncomplete/unknownCompletion/
pendingReview/notEvaluable/dataMissing/rawDenominator/excluded/
denominatorComplete/ruleVersion/days/cases[]/windows[]`。
dashboard 只认 `strictDenominator` 为正式分母，禁止回退通用
`denominator`；分项不自洽（完成+未完成+未知≠分母）或
`denominatorComplete≠true` 时抑制完成率；pending_review 单独
统计不进分母；完成状态未知进分母、不计完成、单列（文献口径）；
分母 0 不可评估不显 0%。无副作用（只读汇总）。
`system/health` 无副作用；dashboard 启动就绪与 `/api/health`
探活均验身份结构，防其他服务占端口假健康。

注意：`sepsis-assessment` 与 `icu05-bundle` 是 GET 带写副作用
（可能落盘筛查预警），只在详情页按需调用，不轮询。两接口无 asOf
入参，服务端用当前时刻回看，响应带 `asOf`；dashboard 统一截面
以各响应 asOf 标注，不得声称与总览截面同一时刻。

## 关键 DTO 事实

- 患者视图只有 `id/patientId/encounterId/label/bed/department/admittedAt/
  simulated/version/createdAt`：**无年龄、性别、诊断、住院号、责任医生**
  （年龄/性别内部字段不输出）。页面相应显示「未知」，不编造。
  `encounterId` 含特殊字符且不可靠拆分住院号，不得当住院号展示。
  `admittedAt` 可为 null，页面显示「入科时间未知（数据异常）」。
- 患者接口路径只有 `{id}`、无 encounterId 参数，多次入科无法指定
  历史住院，服务端解析当前住院；适配器多 stay 并存、历史不串数据。
- 观测 DTO 含 `parameterCode/value/unit/eventTime/qualityStatus/
  clinicalUse/sourceResultStatus` 等。参数编码实际出现：
  HR/MAP/SBP/DBP/RR/GCS/TEMP/SPO2/LACTATE 及 IBP/NIBP 通道变体；
  无肌酐/胆红素/血小板/尿量编码，本地 SOFA 在真实模式必然不完整，
  只作参考。`qualityStatus ∈ valid/unverified/invalid`，
  `clinicalUse=context_only` 的观测不参与评分。
- sepsis-assessment 无 SOFA、无感染确诊结论：`screeningStatus ∈
  unavailable/review_required/insufficient_data/not_triggered`，
  `qsofa` 可为 null（缺项不计零），规则版本字段名是 `engine`
  （`clinical-review-v2`）。正式判定只认后端，本地规则不双判定。
- ICU-05：`status ∈ unavailable/no_t0/not_met/septic_shock/
  suspected_review/unknown`，`ruleVersion` 随响应返回，
  三态 `Boolean|null` 保留为无法判定。
- ward-priority 在 `/quality` 下，无分页、无评分，是复核队列不是风险分。
- models/status 当前恒为未就绪（`realModelRunning:false`），
  界面显示「模型不可用」，趋势规则标注非机器学习。
- 预警 `status ∈ pending/acknowledged/deferred/confirmed/rejected/closed`，
  `severity` 实际产生 critical/high，`kind ∈ suspected_shock/
  infection_abnormal/early_warning`。处置动作：
  acknowledge/confirm/reconfirm/false_positive/reject/defer/close，
  非法流转 409，处置前须拿最新 version，409 后刷新重试并换幂等键
  （本系统幂等键由处置意图稳定生成，版本变化自动换键）。

## 不存在 / 待后端补齐

- 无 SOFA 自动评分接口（仅人工 experimentalSofa）、无感染事件/尿量/
  升压药剂量接口、无年龄性别诊断字段、无 asOf 入参、无游标分页。
- `risk-assessments` 写接口真实患者不可用（422），不作真实评估权威。
