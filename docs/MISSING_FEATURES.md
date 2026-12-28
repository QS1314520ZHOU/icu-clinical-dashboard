# ICU Clinical Dashboard 缺失功能与阻塞清单

- 生成日期：2026-12-25（UTC）
- 口径：只读审计 `SmartCare`、`DataCenter` 与 Dashboard 代码；**未修改任何数据库、配置或业务代码**；本报告只列字段/集合/聚合计数与通用项目名，无 PII 值。
- 说明：本清单区分“源库缺失/稀疏”“Dashboard 代码未实现/未映射”“真实联调阻塞（环境/服务未配置）”“源库质量缺陷”四类。状态标记沿用 `REAL_CONFIRMED`、`API_CONFIRMED`、`SCHEMA_CONFIRMED`、`DEMO_ONLY`、`NOT_IMPLEMENTED`、`BLOCKED`。
- 结论口径：页面 13/13、API 17/17 仅结构完成；真实端到端验证 0/13 页面、0/14 临床/数据 API、0/10 计算域；实时监护 0/3；AI 1/6；ICU-05 严格口径与真实观测链路均为 `BLOCKED`。

## 0. 缺失项总览（按优先级）

| 编号 | 缺失/阻塞项 | 类别 | 影响功能 | 状态 | 优先级 |
|---:|---|---|---|---|---|
| M1 | 真实后端/quality/agent/宿主授权未配置、未联调 | 环境阻塞 | 全部真实模式 | `BLOCKED` | P0 |
| M2 | Java `clinical-data` 源集合 `sepsis_clinical_observation` 不存在 | 源集合缺失 | ③生命体征、④GCS、⑤SOFA、⑦检验、⑩尿量、⑱时间轴/回放 | `BLOCKED` | P0 |
| M3 | ICU-05 严格分母/pending 口径未证实、源表质量缺陷 | 数据质量/联调阻塞 | ⑮Bundle、⑯质控 | `BLOCKED` | P0 |
| M4 | 在院权威口径差 3 人（SmartCare 124 vs DataCenter 127） | 口径冲突 | ①总览、⑲科室/床位 | `BLOCKED` | P0 |
| M5 | 数据新鲜度滞后 31~39 天、无真实实时推送 | 源/能力缺失 | ③实时监护、⑰预警、⑱回放 | `NOT_IMPLEMENTED` / `DEMO_ONLY` / `BLOCKED` | P0 |
| M6 | SOFA 真实子项输入缺失（呼吸支持/升压药剂量/尿量窗） | 数据+契约缺失 | ⑤SOFA、⑯ICU-05 | `BLOCKED` | P0 |
| M7 | APACHE II 无计算/接口/页面 | 功能未实现 | ⑥APACHE II | `NOT_IMPLEMENTED` | P1 |
| M8 | DataCenter 质量表仅 2 个院级指标、无 ICU-05 | 源数据缺失 | ⑯质控 | `REAL_CONFIRMED`（仅院级）/ 不可支撑 | P0 |
| M9 | 检验/血气/检查无 Dashboard 映射与完整编码 | 契约+接口未实现 | ⑦检验趋势、⑧检查报告、⑨血气 | `NOT_IMPLEMENTED` / `BLOCKED` | P1 |
| M10 | 医嘱/用药执行/护理记录/提醒无接口与映射 | 接口未实现 | ⑪医嘱执行、⑫护理记录/提醒 | `NOT_IMPLEMENTED` | P1 |
| M11 | 置管/设备/高频参数未接入；CRRT 专有数据缺失 | 接口未实现+源缺失 | ⑬置管/设备、实时监护、⑩/⑳ | `NOT_IMPLEMENTED` | P1 |
| M12 | 出入量/尿量时序聚合未实现（仅 `URINE_OUTPUT` 字段映射） | 功能未实现 | ⑩出入量/尿量 | `NOT_IMPLEMENTED` | P1 |
| M13 | 脓毒症/感染性休克结构化事件缺失、历史表陈旧稀疏 | 源数据缺失+接口 | ⑭脓毒症评估/感染性休克识别、⑰风险 | `BLOCKED` | P1 |
| M14 | ICU-05 患者级 Hour-1 Bundle 仅 7 天且完成分项全 0 | 源数据不完整 | ⑮Bundle | `REAL_CONFIRMED`（不完整）/ `BLOCKED` | P1 |
| M15 | RASS/疼痛/Braden 无观测编码与接口；GCS 仅部分覆盖 | 源+契约缺失 | ④评分 | `NOT_IMPLEMENTED` / `BLOCKED` | P1 |
| M16 | 科室/医疗组字典编码不一致、床位无实时状态、流量指标无接口 | 字典/接口缺失 | ⑲科室分析/床位统计 | `NOT_IMPLEMENTED` / `BLOCKED` | P1 |
| M17 | 真实 AI/Agent 未配置；RAG/解释/草稿/多 Agent 未实现 | 能力未实现/阻塞 | ⑳AI 辅助 | `NOT_IMPLEMENTED` / `BLOCKED` | P2 |
| M18 | 真实 ML 模型预测缺失（`model.prediction=null`） | 能力未实现/源不完整 | ⑳AI、⑤风险、⑰预警 | `NOT_IMPLEMENTED` / `BLOCKED` | P2 |
| M19 | 时间轴/回放无专用接口、真实历史 stay 不支持 | 接口限制 | ⑱时间轴/回放 | `DEMO_ONLY`（完整回放）/ `BLOCKED` | P2 |
| M20 | 时间清洗/字典清洗未落地；PII 脱敏需全链路验证 | 数据治理 | 全部 | `BLOCKED`（验收前） | P2 |
| M21 | 测试未运行、无患者级明细质量抽样 | 验证缺口 | 全部 | 未验证 | P2 |

---

## 1. P0 级：真实上线/数据正确性的硬阻塞

### M1 真实后端、quality、agent 与宿主授权均未配置/未联调
- **现状**：Dashboard 真实模式经 `HttpClinicalAdapter` 访问上游 HTTP（`CLINICAL_API_KIND=sepsis-java | patient-card | clinical`），另有 `QUALITY_API_BASE_URL`（quality）、`AGENT_API_BASE_URL`（agent）、`HOST_AUTH_VERIFY_URL`（宿主授权）。本次只读审计未发现可用的真实医院环境；`DATA_MODE=real` 仍未启用。
- **已实现**：适配器契约、宿主授权框架、SSR 数据出口、身份派生、错误处理、未配置显式拒绝（quality 未配置 `/api/quality` 503；agent 未配置 503；实时真实模式 503 `realtime_not_configured`）。
- **缺失**：真实服务地址/令牌/科室范围、宿主 iframe 真实环境、真实接口返回形状与业务口径验证。
- **影响**：所有页面/API 的真实数据端到端验证 = 0；只能做代码与源库双侧核对。
- **状态**：`API_CONFIRMED`（框架）/ `BLOCKED`（真实联调）。
- **解除条件**：提供联调环境并完成认证/探活；`GET /api/datasource` 逐域显示 connected；真实接口返回与契约逐字段比对。

### M2 Java `clinical-data` 的源集合 `sepsis_clinical_observation` 在两库均不存在
- **实测**：`SmartCare` 259 个集合、`DataCenter` 23 个集合中均无 `sepsis_clinical_observation`（既非空集合也不存在）。
- **现状**：`docs/REAL_DATA_MAPPING.md` 指向 Java `GET /api/v1/patients/{id}/clinical-data?hours=72`，`@Document("sepsis_clinical_observation")`；Dashboard 已映射观测契约（15 个指标、参数 21 编码、单位换算、质量/未来时间过滤、去重/合理范围）。但真实源数据落库位置/写入链路不在本次允许扫描的两个库内。
- **不能推断**：不排除 Java 连接其他数据库或内存/其他存储；按审计边界不扫描其他库，不能猜测。
- **影响**：③生命体征时序、④GCS、⑤SOFA 实时输入、⑦检验趋势（LACTATE 等）、⑩尿量、⑱时间轴/回放的真实观测链路全部 `BLOCKED`；`patient-card` 模式无观测时序，真实模式扩展检验/检查/监护为空（`lib/workspace-data.ts` 不造数）。
- **状态**：`BLOCKED`（源集合缺失）；`API_CONFIRMED`（契约）。
- **解除条件**：上游确认 `sepsis_clinical_observation` 实际存储库/写入链路与字段返回；QA 环境真实 `clinical-data` 返回样例；验证 `CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/FIO2` 等编码是否实际返回。

### M3 ICU-05 严格分母与 `pending_review` 口径未证实，源表质量缺陷
- **规则（不可改）**：`pending_review` 不进正式分母、单独统计；不可评估/缺失数据独立统计；分母为 0 或分项不完整不得显示 0%；区分原始分母与正式分母；保留规则版本和统计时间范围。
- **源表实测（`icu_monthly_summary` ICU-05-1h/3h/6h，153 行）**：
  - `pending_review_count` 只在 84/153 行出现（54.90%），缺失 69/153（45.10%）；有值行合计 2,061（含汇总+科室重复，1h/3h/6h 各 687 不可相加）。
  - `formal_included_count/formal_pending_count/formal_excluded_count/formal_unknown_count/no_history_count` 只在 **9/153 行**出现（2026-08~10 汇总行）；其余 **144/153 行**无法确认 `denominator` 是否已排除 pending。
  - 9 行 `formal_*`：included 1,680 / pending 657 / excluded 4,881 / unknown 0 / no_history 345；但 `candidate_mode` 在 84 行全部为 `active`、`excluded_den=0`。`lib/quality-adapter.ts` 旧回退逻辑会把 `active + excluded_den=0` 解释为“分母含 pending”，与 9 行 `denominator=formal_included_count` 的“已排除 pending”语义冲突。
  - 零分母 41/153 行（26.80%）；其中 **8/153 行（5.23%）`denominator=0 & value=0 & data_available=true`**，源表已把“不可评估”写成 0%，包括 `2025-09` 1h/3h 汇总、`2026-11` 3439 科室 1h/3h/6h、`2026-12` 1h/3h/6h 汇总。
  - 汇总行（`dept_code` 为 `配置时认真选择正确的科室,...` 逗号串）57/153（37.25%），干净科室行 96/153；汇总与科室行分母/分子不一致：2026-10 1h 汇总 177/1 vs 3439 99/1 + 2927 35/0 = 134≠177；2026-11 1h 汇总 155/2 vs 3439 0/0 + 2927 3/0 = 3≠155；2026-12 1h 仅汇总 0/0。
  - 源表 **无 `ruleVersion` 字段**、无 `denominatorComplete`；`icu_indicator_detail_cache` 1,547 行中 ICU-05 明细 0 条；`icu_indicator_exclusion` 0 行；`icu_exclusion`/`prone_quality_daily` 0 行。
- **Dashboard 现状**：`lib/icu05-denominator.ts` 已实现严格分类/汇总/对账与 `rateOf` 抑制；`lib/quality-adapter.ts` 支持新透传 9 字段（`strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`），旧响应回退分项区隔；但真实 quality API 是否返回新字段未联调（0/9 已证实）。
- **影响**：⑯ICU-05 质控统计无法给出可审计的严格分母/分子与 pending 分项；若直接展示源表 `value`，8 行违规会把“不可评估”显示为 0%。
- **状态**：`REAL_CONFIRMED`（源表数字）/ `API_CONFIRMED`（严格逻辑）/ `BLOCKED`（上游口径与真实返回）。
- **解除条件**：quality 服务部署严格分母版并返回全部新透传字段；确认 `candidate_mode=active` 语义及 `pending_review_count` 缺口；重建预聚合；确认 `ruleVersion`/统计时间范围来源；对 8 行违规/57 行脏 dept_code 做修复或在契约层校验；真实接口验收 `pending_review` 单列、`denominator=0` 不显示 0%、分项不全抑制。

### M4 在院权威口径不一致（124 vs 127）
- **实测**：SmartCare `patient.status='admitted'` 124 人；DataCenter `VI_ICU_ZYBR.zyzt='在科'` 127 人；交集 124；仅 DataCenter 3 人（2964 2 人、3409 1 人）；交集科室不一致 0。多出的 3 人在 SmartCare 为 1 条 `invalid` + 2 条 `wait_admitted`。
- **其他异常**：`patient.status` 存在拼写 `invaild` 1 条、`valid` 1 条；`wait_discharged` 21、`wait_admitted` 3；`department` 含占位脏行 `配置时认真选择正确的科室`。
- **影响**：①患者总览与⑲科室分析若混用两库，在院人数/床位占用会在 124 与 127 间摆动（占用率 77.02% vs 78.88%）。
- **状态**：`REAL_CONFIRMED`（差异）/ `BLOCKED`（权威口径）。
- **解除条件**：上游明确在院权威口径与同步时效；Dashboard 只消费真实 API 的授权范围结果；对账差异有书面说明。

### M5 数据新鲜度不足且无真实实时推送
- **实测**：审计日 2026-12-25；SmartCare `bedside` 最新 2026-11-17、`drugExe` 2026-11-24、`score` 2026-12-10；DataCenter 主表 2026-11-16~11-18；整体滞后约 31~39 天。在院 124 在 `bedside` 的“最近 24h / 最近 7d 从 now 起”均为 0 条。
- **未来/脏时间**：`bedside` 中 `time > now` 966 条（`param_in_day`/`param_out_day` 各 483 条，来自 6 名已出科患者，最大 2030-11-03）；2026-11-18 后共 1,047 条；`nurseRecords` 1 条未来时间（2027-01-02）；`VI_ICU_EXAM.collectTime` 最小 2000-01-09。
- **实时能力**：`/api/realtime/stream` 真实模式 503 `realtime_not_configured`，仅 Demo SSE；`deviceCap` 14,796,259 条与 `deviceOnline` 364 条未映射；无推送服务/事件契约。
- **影响**：③实时监护端到端完成度 0/3；不能把库内最新记录冒充“当前”；⑰预警/⑱回放的真实时效不成立。
- **状态**：`NOT_IMPLEMENTED`（真实实时）/ `DEMO_ONLY`（SSE）/ `BLOCKED`（同步与联调）。
- **解除条件**：源库同步 SLA 确认并补齐至当前；未来时间/异常时间清洗规则与血缘；提供可接入的实时推送服务（WebSocket/SSE）及事件契约；真实端到端展示数据时间与新鲜度。

### M6 SOFA 真实子项输入不完整
- **所需输入**（`lib/sofa.ts`）：`pfRatio` + `respiratorySupport`；`platelets`；`bilirubin`；`map` + `norepinephrine/epinephrine/dopamine/dobutamine` 剂量；`gcs`；`creatinine` + 24h `urine`。
- **实测覆盖（在院 124）**：PaO₂ 87/124、血小板 99/124、胆红素 102/124、肌酐 98/124、GCS 66/124、尿量 `param_niaoLiang` 117/124（完整 24h 时间窗未证实）；`score.sofa` 历史仅 1/124（1 条）；`deviceBind(type=vent)` 仅 53/124，呼吸支持无观测编码；升压药剂量/执行时序无 Dashboard 编码/接口（`ZYYZ` 仅医嘱名/剂量，非实际给药；`score_records` 仅 7 天片段）。
- **影响**：真实 SOFA 多数患者不完整；`lib/sofa.ts` 只能保留 partial/下限，不能冒充完整评分；ICU-05 的 SOFA 相关判定同样受限。
- **状态**：`BLOCKED`（输入缺失）。
- **解除条件**：扩展 `clinical-data` 契约或上游 SOFA 计算接口返回分项/完整性；确认呼吸支持（设备绑定/医嘱）、升压药执行剂量、24h 尿量桶的权威来源；真实联调验收部分评分展示口径。

### M7 DataCenter 质量表无 ICU-05/专科指标
- **实测**：`VI_ICU_QUALITY` 66 行 + `VI_ICU_QUALITY1` 13 行，仅 `HosShouZhiHuanZheTotalNum`、`HosShouZhiHuanZheTotalChuangRiNum` 两个院级指标（2023/2024 年份）；无 ICU 专科/ICU-05 指标。`VI_ICU_KSXX` 1,360 行仅 11 行匹配 ICU 科室码；`VI_ICU_YLZ` 262 行 0 行匹配。
- **影响**：DataCenter 不能补齐 ICU-05 质控；ICU-05 只能依赖 SmartCare `icu_monthly_summary`（但该表本身存在 M3 问题）。`KSXX`/`YLZ` 不能直接作为科室/医疗组字典。
- **状态**：`REAL_CONFIRMED`（仅院级）；ICU-05 支撑缺失。
- **解除条件**：上游在 DataCenter 或 quality 服务侧提供 ICU-05 指标/明细；或确认 SmartCare 汇总为唯一权威并完成质量治理；明确科室编码映射表。

---

## 2. P1 级：功能接口/数据来源缺失

### M8 APACHE II 评分无计算/接口/页面
- **实测**：源库 `score.apacheII` 11,852 条 / 6,085 人（在院 19/124，21 条），`totalScore` 数值完整（0~47）；但 Dashboard 无 APACHE II 评分计算、适配器字段映射、API 或页面。
- **影响**：⑥APACHE II 仅“源库有数据”，功能未实现；临床计算完成度缺 1 项。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`。
- **解除条件**：明确 APACHE II 是否由后端统一计算或 Dashboard 本地计算；若是历史录入需确认口径/来源；补契约、页面、验收样例与缺失处理。

### M9 检验/血气/检查未映射，检验项目编码不全
- **源数据存在**：`VI_ICU_EXAM_ITEM_20261116` 2,417,367 行 / 6,210 人（全部匹配 SmartCare）；在院乳酸 104/124、血小板 99/124、肌酐 98/124、胆红素 102/124、PaO₂ 87/124；`EXAM` 732,566；`REPORT` 173,381（在院 110/124）；`bGATemp` 111,021（在院 57/124）。
- **缺失**：
  - Dashboard `PARAMETER_CODE_MAP` 仅 15 指标，检验/血气完整项目（WBC、PCT、HCT、pH、PCO2、PO2、K/Na 等）未映射；
  - 无直连 DataCenter；`clinical-data` 是否返回 `CREA/TBIL/PLT/PF_RATIO` 未验证；`sepsis_clinical_observation` 缺失（M2）；
  - 无检查报告接口/字段映射（`VI_ICU_REPORT.conclusion` 等）；
  - `VI_ICU_EXAM_ITEM` 当前表仅 8 天切片（55,471 行/129 人），与备份表 2,417,367 行不同源/不同覆盖，不能混用；
  - `bGATemp` 仅 `mrn` 关联（6,856/6,867=99.84%），与 `EXAM` 仅 5 样本 reportID/时间对齐（5/5），不等于全量报告级关联。
- **影响**：⑦检验趋势、⑧检查报告、⑨血气分析均为“源库有数据但 Dashboard 不可用”；`lib/workspace-data.ts` 真实模式为空。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED` / `BLOCKED`。
- **解除条件**：扩 `MetricCode`/`PARAMETER_CODE_MAP` 与单位换算或新增检验/检查接口；上游明确表源与时间范围；联调真实返回并验收。

### M10 医嘱/用药执行/护理记录/护理提醒无接口与映射
- **源数据存在**：SmartCare `drugExe` 2,343,852（在院 103/124，41,184）、`nurseOrder` 357,170、`nurseOrderExe` 4,041,651、`nurseRecords` 919,337（在院 124/124）、`nurse_reminders` 220,900（在院 124/124）、`criticalValue` 14,285、`conventionalWarnRecord` 8,723；DataCenter `ZYYZ` 8,562,033（在院 124/124，109,035）、`HSZ_YYZXJL` 3,619,551（在院 123/124，51,302）。
- **缺失**：
  - 无已证实的 Java 医嘱/护理接口（`docs/REAL_DATA_MAPPING.md`、`lib/integration-status.ts` 明确 not_implemented）；
  - `Intervention` 契约（type/startTime/endTime/dose/doseUnit）未映射；
  - 医嘱≠执行：`ZYYZ` 是医嘱（含剂量），实际执行时序在 `HSZ_YYZXJL.exeTime`（缺失 698,236/3,619,551=19.29%）/`drugExe.startTime/endTime`，不能互相替代；
  - `nurse_reminders` 是提醒事件，不能替代 Java 权威预警；
  - `nurseRecords.templateName` 为 null 875,811/919,337=95.27%，内容结构需确认。
- **影响**：⑪医嘱与用药执行、⑫护理记录/护理提醒源库存在但 Dashboard 不可用；`lib/workspace-data.ts` 真实模式不造数。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（接口）/ `BLOCKED`（口径）。
- **解除条件**：上游提供医嘱/执行/护理接口与字段契约；明确执行时间/剂量/状态口径；真实联调验收。

### M11 置管/设备/高频参数未接入；CRRT 专有数据缺失
- **源数据存在**：`tubeExe` 76,428（在院 95/124，794；气管插管 6,040、CVC 合计 5,788、透析管 1,168、ECMO 164 等）；`deviceBind` 5,031（vent 4,780、monitor 250、crrt 1；在院 53/124，70 条，51 条 `unBindTime=null`）；`deviceOnline` 364；`deviceCap` 14,796,259；`prone_session` 111；`PATOPER` 5,448（在院 24/124，26 条）。
- **缺失**：
  - 置管/设备/高频参数无 Dashboard 接口与映射；`deviceCap.code` 全集与观测契约映射未验证；`workspace-data.ts` 真实模式为空；
  - **CRRT 专有治疗/剂量/时长**无集合、无接口：`PATOPER` 关键词 CRRT 5、气管插管 0、CVC 0、俯卧位 0、气管切开 193、纤支镜 13、ECMO 1；`deviceBind(type=crrt)` 仅 1；`ZYYZ` `crrt` 17,945 条只是医嘱名；
  - `PATOPER` 是手术/操作记录，不能替代 CRRT 治疗记录或气道操作统计（`气管插管=0`）；
  - 设备绑定在院覆盖仅 53/124（42.74%），不能作为完整呼吸支持状态。
- **影响**：⑬置管/导管与设备绑定、实时监护（0/3）、CRRT 相关展示均不可宣称完成。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（接入）/ CRRT 专有 `NOT_IMPLEMENTED`（源缺失）。
- **解除条件**：明确 CRRT 治疗数据来源与字段（或上游接口）；提供设备/置管接口；验证 `deviceCap` 高频参数契约。

### M12 出入量/尿量时序聚合未实现
- **源数据存在**：`bedside.param_niaoLiang` 在院 117/124（8,429 条；`bedside` 无 `unit` 字段，`configParam` 字典 `unit=ml`、`dataType=num`）；`bedside` 有 `param_in_day`/`param_out_day`（`configParam.unitCode=unit_ml`，含 6 名已出科患者未来 2030 年脏数据）；`configParam` 含静脉入量等；`patient-card` 有 `ioInMl/ioOutMl/urineMl/ioBalanceMl/ioWindowStart/ioWindowEnd`（24h 汇总）。
- **缺失**：
  - 仅 `URINE_OUTPUT` 映射（mL/h 小时桶），24h 出入量汇总字段未映射；
  - 无出入量/尿量时序聚合、平衡计算、完整 24h 窗口校验；
  - 禁止把 24h 汇总拆造成小时时序（`docs/REAL_DATA_MAPPING.md` 明确）；`param_niaoLiang` 单位/时间桶/累计口径需确认。
- **影响**：⑩出入量/尿量仅字段映射完成，临床计算完成度缺 1 项；SOFA 肾项尿量输入也不完整。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（聚合）/ `BLOCKED`（口径）。
- **解除条件**：确认尿量/出入量小时桶与单位、累计/瞬时语义；补聚合规则与缺失处理；真实联调验收。

### M13 脓毒症/感染性休克结构化事件缺失，历史表陈旧稀疏
- **实测**：
  - `diseaseDiagnosis` 517（shockDiagnosis 300、septicShock 171、sepsisShock 30、其他 16；2023-08-23~2026-08-25；在院 0）；
  - `infectionShock` 97（2023-11-20~2024-09-08；在院 0）；`infectionShockV2` 30；`DanBZYujing` 28,488（仅 2023-10-18~10-23 六天，四类各 7,122；在院 0）；
  - DataCenter `ZYBR.ruYuanDiagnose` 关键词 661/25,265=2.62%；`ICD` 匹配 121/46,590=0.26%（仅文本线索）；
  - 无结构化培养结果/药敏、无感染事件时序、无培养-抗生素配对数据；`ZYYZ` 的 `bloodCulture` 14,798、`antibiotic` 122,118、`vasoactive` 69,804 只是医嘱名。
- **Dashboard 现状**：`lib/sepsis.ts` 需要 `infectionPaired` 与 `suspectedInfectionHour`，真实无来源；Java `sepsis-assessment` 仅 `screeningStatus/qsofa/findings/ruleVersion`，`sofa=null`、无感染确诊；`infectionPaired` 只存在演示/测试路径；`app/sepsis` 页面不能凭现有源库完成真实脓毒症/感染性休克识别。
- **影响**：⑭脓毒症评估/感染性休克识别源库未覆盖（陈旧稀疏）、真实 `BLOCKED`；ICU-05 患者级 Bundle 判定也缺少可靠感染/完成事件。
- **状态**：`REAL_CONFIRMED`（源，陈旧稀疏）/ `NOT_IMPLEMENTED`（结构化感染事件）/ `BLOCKED`。
- **解除条件**：提供结构化脓毒症/感染性休克诊断、感染事件、培养结果与抗生素执行配对数据或上游评估接口；明确“规则筛查≠诊断”的展示口径。

### M14 ICU-05 患者级 Hour-1 Bundle 源数据不完整
- **实测**：`score_records` 中 `sepsis_bundle_tracker` 542 条 / 211 患者；仅 2026-03-25~03-31（7 天）；状态 overdue_3h 526、overdue_1h 10、pending 6；`compliant_1h=true` 0、false 536、null 6；首剂抗生素/乳酸/血培养 `completed` 均为 0；`fluid_resuscitation` 全为 `not_applicable`；无 `pending_review` 状态。
- **缺失**：无近期/全量患者级 Bundle 数据；无完成分项；无 pending_review 人工复核字段；上游 Java `icu05-bundle` 真实返回未联调（`BLOCKED`）；`score_records` 中 `pending` 是超时计时状态，不能当 `pending_review`。
- **影响**：⑮ICU-05 患者级 Bundle 在源库覆盖判定为不足；Dashboard 患者工作台/脓毒症专科页的真实 Bundle 展示 `BLOCKED`。
- **状态**：`REAL_CONFIRMED`（源，不完整）/ `API_CONFIRMED`（契约）/ `BLOCKED`。
- **解除条件**：Java `icu05-bundle` 真实接口联通并返回 `status/statusLabel/ruleVersion/windows[].state/message` 与患者级数据；确认 `pending_review` 单列口径；源表补齐完成分项或明确该功能只由 Java 评估接口提供。

### M15 RASS/疼痛/Braden 无观测编码与接口，GCS 覆盖不足
- **源数据存在**：`score` 中 `gcsScore` valid 1,071,530、`rass` 149,810、`painScore` 206,646、`bradenScore` 95,470；在院 GCS 66/124（53.23%）、`bedside.param_score_gcs_obs` 66/124。
- **缺失**：Dashboard 观测契约/`PARAMETER_CODE_MAP` 仅 `GCS`；RASS/疼痛/Braden 无观测编码、无适配器映射、无后端接口；`patient-card` 的 `pressureDamageRisk` 是否来源于 Braden 未证实；在院 GCS 仅 66/124，另外 58 人无 GCS 观测（缺失不能当正常/15 分）。
- **影响**：④GCS/RASS/疼痛/Braden 仅源库存在，Dashboard 可用性不足；本地计算/页面无法完整展示。
- **状态**：`REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（RASS/疼痛/Braden 接入）/ `BLOCKED`（GCS 覆盖）。
- **解除条件**：确认评分数据是否由后端评估接口提供；扩观测编码/适配器字段；缺失显示未知并抑制评分。

### M16 科室/医疗组字典不一致，床位无实时状态，流量指标无接口
- **实测**：`KSXX` 1,360 行仅 11 行匹配 SmartCare 11 个 ICU 科室码（0.81%）；`YLZ` 262 行 0 行匹配；`department` 12 行含 1 条占位脏行；`configBed` 161 床仅配置字段（无 status/patientId/空床标志）；在院 124/161=77.02%（空床 37 为推导值）；分科室占用率 37.50%~93.55%；在院 124 均匹配床位。
- **缺失**：DataCenter 科室/医疗组编码映射未确认；无真实床位实时状态（空床/占用只能由患者截面推导）；`admissionsToday/transfersIn/transfersOut/dischargesToday` 真实模式恒 null（无接口，不推算）；`avgLosDays` 依赖入科时间，缺失不伪造。
- **影响**：⑲科室分析/床位统计仅部分可算；科室/医疗组字典不能直接使用 DataCenter 表；真实空床/实时床位状态不能宣称完成。
- **状态**：`REAL_CONFIRMED`（配置/床位与患者截面）/ `NOT_IMPLEMENTED`（实时状态/流量）/ `BLOCKED`（科室编码映射）。
- **解除条件**：提供权威科室/医疗组映射表；定义床位占用/空床/实时状态来源；提供流量指标接口或明确只能由患者截面推导的口径。

---

## 3. P2 级：AI/ML、时间轴回放、数据治理与验证缺口

### M17 真实 AI/Agent 未配置，RAG/预警解释/SBAR 草稿/多 Agent 未实现
- **现状**：`/api/agent` 有 GET/POST 路由、Provider 抽象、参数校验、超时/错误处理；`AGENT_API_BASE_URL` 未配置时真实模式禁用/拒绝且禁止回退 Demo，`/ai` 页面明确“基于规则，不调用 LLM”。已实现的是 1/6 AI 能力（仅契约/路由），真实调用 `BLOCKED`。
- **缺失**：
  - 真实 Agent/LLM Provider 未配置；
  - RAG 指南/制度知识库问答、引用校验（Citation）未接入 Dashboard；
  - LLM 预警解释生成未实现（预警解释为规则/原文字段）；
  - SBAR/病程草稿 AI 生成与人工审核/回写未实现（AI 台的 SBAR 是本地规则草稿，`lib/ai-features.ts（原 ai-workspace 规则拼装已删除）`）；
  - 多 Agent 编排/工具调用/审计未实现；源库 `clinical_tasks` 10,431、`llm_call_logs` 2,880、`ai_monitor_logs` 61,262 等未接入 Dashboard，且非全部为临床可用产出。
- **影响**：⑳AI 辅助与模型预测未实现；AI 功能完成度 1/6=16.67%；不能把规则摘要/SBAR 规则草稿包装为 AI 能力。
- **状态**：`API_CONFIRMED`（`/api/agent` 契约与 Provider 抽象）/ `NOT_IMPLEMENTED`（RAG/解释/草稿/多 Agent）/ `BLOCKED`（真实 Provider）。
- **解除条件**：配置真实 `AGENT_API_BASE_URL` 并验证权限/脱敏/审计；实现并验收 RAG 引用、预警解释、草稿审核、多 Agent 编排；保留人工审核与“不自动医嘱/不自动决策”红线。

### M18 真实 ML 模型预测缺失
- **现状**：`lib/risk-view.ts` 7 项任务（脓毒症/休克/呼吸恶化/AKI/循环衰竭/器官恶化/整体恶化）仅有**趋势规则**，`model.prediction` 真实模式恒 null；`models/status` 仅状态映射（`model_available` 等）。
- **源库证据**：`score_records` 34,688 条/298 人仅 2026-03-25~31；其中 `model_backend/model_available/model_path` 各 293 条（仅 `temporal_risk_scanner`），`risk_score/severity` 5,608 条（仅 `weaning_assessment`）；`integrated_risk_reports` 641 条；均未接入 Dashboard，无特征集/版本/训练窗/校准/性能证据。
- **影响**：⑳AI 辅助与模型预测、临床计算“真实 ML/风险预测”均未实现；⑰风险预警只能用规则，不得冒充模型预测。
- **状态**：`NOT_IMPLEMENTED`（预测）/ `BLOCKED`（模型/数据/验证）。
- **解除条件**：明确模型服务与特征/版本/监控契约；时间切分离线验证、影子运行、校准；Dashboard 区分“规则评估”与“ML 预测”，模型不可用时明确降级。

### M19 时间轴/回放无专用接口，真实历史 stay 不支持
- **现状**：`/timeline`、`/replay` 页面与 `/api/timeline`、`/api/replay` 存在，但事件由本地已映射数据装配；真实模式完整回放依赖 `clinical-data` 时序（M2 阻塞）；`patient-card` 模式无时序（观测为空）；Java 不支持指定历史 encounter；`replay` 完整回放仅在演示种子明确 `DEMO_ONLY`；真实历史住院选择界面明示限制。
- **缺失**：专用时间轴/回放接口、真实历史 stay 参数、完整 72h 以上真实回放数据。
- **状态**：`DEMO_ONLY`（完整回放）/ `BLOCKED`（真实）。
- **解除条件**：上游支持历史 encounter；提供回放接口或明确基于真实观测的装配口径；真实环境验收。

### M20 时间清洗、字典清洗与 PII 脱敏尚未全链路落地
- **实测缺陷**：
  - `bedside` 未来 966 条（最大 2030-11-03，6 名出科患者）、`nurseRecords` 未来 1 条（2027-01-02）、`VI_ICU_EXAM.collectTime` 最小 2000-01-09、`icu_monthly_summary` 脏 `dept_code` 57 行、`department` 占位脏行 1 条、`patient.status` 拼写 `invaild`/`valid`；
  - `ZYBR` 2 组重复 `mrn` 各 2 行；`EXAM_ITEM` 当前表仅 8 天切片，与备份表覆盖差异大；
  - 源库含 PII 字段（`patient.name/idCard/tel/address`、`ZYBR.name/idcardno/tel/contactsPhone/address`、`EXAM/REPORT patName` 等）；Dashboard 映射明确不映射隐私字段，但真实接口/日志/缓存/导出的去标识化仍需联调验证。
- **影响**：若清洗/去标识化不落地，可能出现错误时间、错科室、重复计数、PII 泄漏；当前所有真实链路 `BLOCKED`。
- **状态**：`REAL_CONFIRMED`（缺陷）/ `BLOCKED`（治理验收）。
- **解除条件**：建立清洗规则（未来/占位/重复/拼写）与监控计数；上游 DTO/日志/缓存只出最小必要字段；做隐私影响评估与脱敏抽样验证。

### M21 测试未运行、无患者级明细质量抽样
- **现状**：仓库 `tests/*.test.ts` 共 20 个文件（覆盖评分/规则/ICU-05 分母/映射/适配器/宿主授权/SSR/实时/AI 等），但本轮为只读数据库审计，**未运行 `npm test`**，不得计为通过；本轮对 `bedside` 62.5M 未逐条临床真实性抽样，只做全量计数/分布/关键指标覆盖。
- **缺失**：真实契约测试执行结果、真实环境端到端测试、患者级明细质量抽样、性能/恢复/权限实测。
- **解除条件**：在隔离环境运行测试并记录通过率；对真实接口做契约回放；对源库抽样复核关键指标；验收宿主授权/SSR/隐私出口。

---

## 4. 与九维度完成度的对应关系（缺失项如何影响数字）

| 维度 | 实测 | 主要受限缺失项 |
|---|---:|---|
| 页面完成度 | 13/13=100.00% | 仅结构完成；真实端到端 0/13（M1） |
| API 完成度 | 17/17=100.00% | 仅结构完成；临床/数据 14 个真实联调 0/14（M1/M2/M3） |
| SmartCare 数据覆盖率 | 15/20=75.00% | 未覆盖 ⑦（检验核心不在 SC，M9）、⑧（报告，M9）、⑭（陈旧稀疏，M13）、⑮（Bundle 仅 7 天且完成全 0，M14）、⑳（AI/模型未接入，M17/M18） |
| DataCenter 数据覆盖率 | 8/20=40.00% | 无生命体征/评分/质控/预警/AI 等；质量仅院级（M7） |
| 字段映射完成度 | 10/20=50.00%（参数级 15/15=100%） | 未映射 ④（RASS/疼痛/Braden，M15）、⑤SOFA（无后端/输入不全，M6）、⑥APACHE II（M8）、⑧检查（M9）、⑨完整血气（M9）、⑪医嘱执行（M10）、⑫护理（M10）、⑬设备/置管（M11）、⑱时间轴/回放（M19）、⑳AI 预测（M17/M18） |
| 患者关联成功率 | 24,437/25,263=96.73%（反向 100%） | 3.27% 未匹配为历史外部/未同步；重复组需按在院/住院期限定（M4） |
| 临床计算完成度 | 7/10=70.00% | 未实现 3 项：APACHE II（M8）、出入量/尿量时序聚合（M12）、真实 ML/风险预测（M18）；已实现 7 项真实联调 0/10（M1/M2/M3/M6） |
| 实时监护完成度 | 0/3=0.00%（数据就绪 3/6=50%） | 真实实时流/设备高频映射/实时推送均缺失（M5/M11）；新鲜度不足（M5） |
| AI 功能完成度 | 1/6=16.67% | 仅 `/api/agent` 路由与 Provider 抽象；RAG/解释/草稿/多 Agent/ML 缺失（M17/M18） |

## 5. 不得宣称完成的事项（红线）

1. 不得将 13/13 页面、17/17 API 表述为“真实功能已完成”；真实端到端为 0。
2. 不得将源库存在表述为 Dashboard 已接入；尤其 ⑮Bundle、⑳AI、⑭脓毒症/感染性休克、⑬CRRT 专有数据。
3. 不得把规则评估、规则摘要、规则 SBAR 草稿包装为 LLM/ML 预测。
4. 不得把 `pending`（超时状态）当作 `pending_review`；不得把未完成分项/缺失当 0 或正常；不得把分母 0 显示为 0%。
5. 不得把 DataCenter `PATOPER` 当 CRRT 治疗记录；不得把 `ZYYZ` 医嘱关键词当执行；不得把 `patient-card` 24h 出入量汇总拆造成小时时序。
6. 不得将源库 `alert_records` 直接当作 Java 权威预警已接通；不得用原生 Mongo 作为 Dashboard 真实数据源直连（真实模式必须经 HTTP 适配器）。
7. 不得在报告/接口/日志中输出患者姓名、住院号、证件号、电话、地址、医生姓名等 PII。
8. 不得把本轮未运行的 20 个测试文件计为测试通过。

## 6. 解除阻塞验收问题清单（按顺序）

1. 提供可用真实后端（Java sepsis/patient-card/quality/agent）与宿主授权校验环境，完成 `/api/datasource` 逐域探活。
2. 上游确认 `sepsis_clinical_observation` 实际落库位置/写入链路与 `clinical-data` 返回编码全集（含 CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/FIO2 是否返回）。
3. quality 严格分母版部署，验收新透传 9 字段实际返回，确认 8 行零分母违规/57 行脏 dept_code/144 行无 formal_* 的处理口径与 `ruleVersion`、统计时间范围来源。
4. 明确在院权威口径（124 vs 127 的 3 人）、床位/科室/医疗组映射与流量指标来源。
5. 补齐 SOFA 呼吸支持、升压药执行剂量、24h 尿量窗；确认 APACHE II 计算归属；决定 RASS/疼痛/Braden 与血气/检验/检查/医嘱/护理/设备接口方案。
6. 明确脓毒症/感染性休克结构化事件/培养/抗生素配对数据来源；评估 ICU-05 患者级 Bundle 由 Java 接口提供还是源表补齐。
7. 明确 CRRT 治疗/剂量专有数据源；确认高频设备数据是否进入 Dashboard 观测契约。
8. 配置并验收实时推送服务（WebSocket/SSE）与数据新鲜度 SLA；完成时间清洗。
9. 配置真实 `AGENT_API_BASE_URL` 与模型服务；按“先规则/影子验证、再上线”的路线推进 ML；所有 AI 输出经人工审核。
10. 在隔离环境运行 `npm test`（20 个测试文件）并记录结果；完成真实接口契约验收、PII 脱敏与患者级明细质量抽样。

## 7. 证据

- 聚合：`C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`
  - `db-overview.json`、`sc-metrics.json`、`sc-metrics2.json`、`dc-metrics.json`、`reconcile.json`、`extra.json`、`more.out`
  - 本轮补查脚本：`q9.js`~`q16.js`
  - 注意：`db-overview.json`、`sc-metrics.json`、`extra.json`、`more.out` 等含未脱敏原始样本，禁止外传/粘贴报告。
- 代码（只读）：`lib/adapters/index.ts`、`lib/adapters/mapping.ts`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/integration-status.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/department-stats.ts`、`lib/workspace-data.ts`、`lib/realtime.ts`、`lib/ai-provider.ts`、`lib/ai-features.ts（原 ai-workspace 规则拼装已删除）`、`lib/risk-view.ts`、`app/api/**/route.ts`、`app/**/page.tsx`
- 既有约束文档：`docs/REAL_DATA_MAPPING.md`、`docs/FEATURE_CHECKLIST.md`、`docs/JAVA_API.md`、`docs/AI_ML_AGENT_ARCHITECTURE.md`、`docs/SSR_DATA_SECURITY.md`
- 同批报告：`DATABASE_AUDIT_REPORT.md`、`DATABASE_FIELD_MAPPING.md`、`FEATURE_DATA_COVERAGE.md`、`DATA_RECONCILIATION_REPORT.md`、`IMPLEMENTATION_ROADMAP.md`
