# ICU Clinical Dashboard 功能与数据覆盖报告

- 生成日期：2026-12-25（UTC）
- 审计范围：只读 `SmartCare`（259 集合）与 `DataCenter`（23 集合），以及 `D:\icu-clinical-dashboard` 只读代码（`app/`、`lib/`、`components/`）。
- 脱敏声明：本报告只含聚合计数、字段名、编码、集合名、通用临床项目名；**不含**任何患者姓名、住院号、证件号、电话、地址、责任医生姓名等 PII。
- 口径声明：本报告“数据覆盖”指**源库具备支撑该功能所需的数据与字段且数据量可见**，不代表 Dashboard 已接入或真实 HTTP 联调通过。Dashboard 真实模式通过 `HttpClinicalAdapter` 调上游 HTTP API，不直连 SmartCare/DataCenter。本次没有可运行的真实后端/quality/agent 服务，**全部真实端到端链路统一标记 `BLOCKED`**。
- 与 `DATABASE_AUDIT_REPORT.md`、`DATABASE_FIELD_MAPPING.md` 的九维度数字完全一致。
- 本报告未修改任何数据库、配置或业务代码。

## 0. 状态标记

| 标记 | 含义 |
|---|---|
| `REAL_CONFIRMED` | 源库有真实记录，已通过只读查询实测计数/字段/时间范围 |
| `API_CONFIRMED` | Dashboard 代码/接口契约已实现映射或有确定规则（含契约 fixture），不等于真实联调 |
| `SCHEMA_CONFIRMED` | 仅结构/字典/配置存在，不代表业务数据覆盖 |
| `DEMO_ONLY` | 仅演示种子/模拟输出可见 |
| `NOT_IMPLEMENTED` | 代码明确未实现或未接入 |
| `BLOCKED` | 依赖真实后端/上游配置/缺失源集合，当前无法验证端到端 |

## 1. 九项独立完成度总览（每项独立统计，不合并为单一百分比）

| 维度 | 分子/分母 | 比例 | 计算方法 | 证据 | 主要标记 |
|---|---:|---:|---|---|---|
| 页面完成度 | 13/13 | 100.00% | 已实现页面路由且有页面组件 / 声明的页面路由数 | `app/**/page.tsx` 13 个；见 §2 | `API_CONFIRMED`（结构）；真实端到端验证 0/13 `BLOCKED` |
| API 完成度 | 17/17 | 100.00% | 已实现 Route Handler 的 API 路由 / 声明的 API 路由数 | `app/api/**/route.ts` 17 个；见 §3 | `API_CONFIRMED`（结构）；14 个临床/数据路由真实联调 0/14 `BLOCKED` |
| SmartCare 数据覆盖率 | 15/20 | 75.00% | 20 项功能中，核心数据域在 SmartCare 内存在真实记录的功能数 / 20 | 见 §4；未覆盖 ⑦⑧⑭⑮⑳ | `REAL_CONFIRMED`（源库） |
| DataCenter 数据覆盖率 | 8/20 | 40.00% | 20 项功能中，核心数据域在 DataCenter 内存在真实记录的功能数 / 20 | 见 §4；覆盖 ①②⑦⑧⑨⑪⑫⑲ | `REAL_CONFIRMED`（源库） |
| 字段映射完成度 | 10/20 | 50.00% | 20 项功能中，有真实适配器/接口字段映射的功能数 / 20 | 见 §5；映射 10 项；观测参数级 15/15=100% | `API_CONFIRMED`（契约）；真实联调 `BLOCKED` |
| 患者关联成功率 | 24,437/25,263 | 96.73% | DataCenter `VI_ICU_ZYBR` 去重 `pid` 匹配 SmartCare `patient.hisPid` 去重数 / DataCenter 去重患者数；反向 24,437/24,437=100% | 见 `DATA_RECONCILIATION_REPORT.md` R3/R4 | `REAL_CONFIRMED` |
| 临床计算完成度 | 7/10 | 70.00% | 10 项验算域中，Dashboard 代码已实现确定性规则/纯函数并有测试文件的项数 / 10；真实联调验证 0/10 | 见 §7 | `API_CONFIRMED`（代码）；真实联调 `BLOCKED`；本轮未运行测试 |
| 实时监护完成度 | 0/3 | 0.00% | 端到端可运行真实实时链路能力项中已实现项数 / 3；另数据就绪 3/6=50% | 见 §8 | `NOT_IMPLEMENTED` / `DEMO_ONLY`（SSE）；`BLOCKED` |
| AI 功能完成度 | 1/6 | 16.67% | 6 项 AI 能力中端到端已实现项数 / 6（仅 `/api/agent` 路由与 Provider 抽象契约） | 见 §9 | `NOT_IMPLEMENTED` / `BLOCKED` |

> 禁止把上述 9 项加总或折算为单一百分比。每项口径不同：页面/API 是结构完成度，源库覆盖是“可得数据”，映射与计算是代码契约层，实时/AI 是端到端能力。

---

## 2. 页面完成度明细（13/13 = 100.00%）

| # | 路由 | 页面（入口） | 主要组件/装配 | 真实数据依赖 | 结构状态 | 真实端到端 |
|---:|---|---|---|---|---|---|
| 1 | `/` | 患者总览（ICU 总览） | 总览页 + `AuthorizedPages` | 患者列表/预警/科室汇总 | `API_CONFIRMED` | `BLOCKED` |
| 2 | `/patients/[id]` | 患者工作台（15 页签） | `PatientWorkspace` + `SelectedPageClient` | 患者详情/观测/评分/预警/评估 | `API_CONFIRMED` | `BLOCKED` |
| 3 | `/alerts` | 预警中心 | `AlertsBoard` | Java `/alerts` + 处置 `/review` | `API_CONFIRMED` | `BLOCKED` |
| 4 | `/replay` | 时间轴回放 | `ReplayBoard` | 患者时序 + 本地装配 | `API_CONFIRMED`（页面） | `BLOCKED`（完整回放 `DEMO_ONLY`） |
| 5 | `/monitor` | 多参数监护 | `SelectedPageClient kind=monitor` | `clinical-data` 生命体征 | `API_CONFIRMED` | `BLOCKED` |
| 6 | `/labs` | 检验检查 | `SelectedPageClient kind=labs` | `clinical-data` 检验观测（乳酸等） | `API_CONFIRMED` | `BLOCKED` |
| 7 | `/organ` | 器官评估 | `SelectedPageClient kind=organ` | 观测指标 + 本地 SOFA | `API_CONFIRMED`（页面） | `BLOCKED` |
| 8 | `/sepsis` | 脓毒症专科 | `SelectedPageClient kind=sepsis` | 脓毒症评估 + ICU-05 Bundle | `API_CONFIRMED` | `BLOCKED` |
| 9 | `/risk` | 风险预测 | `SelectedPageClient kind=risk` | 7 任务趋势规则 + 模型状态（预测恒 null） | `API_CONFIRMED`（页面） | `BLOCKED` |
| 10 | `/ai` | AI 工作台 | `AiBoard` | 本地规则摘要 + `/api/agent`（真实 Provider 未配置） | `API_CONFIRMED`（页面） | `BLOCKED` |
| 11 | `/quality` | 质控统计 | 质控页 | quality 三接口 + 严格分母对齐 | `API_CONFIRMED`（页面） | `BLOCKED` |
| 12 | `/timeline` | 时间轴 | 时间轴页 | 观测/预警/评分本地装配 | `API_CONFIRMED`（页面） | `BLOCKED` |
| 13 | `/department` | 科室分析 | 科室页 | `ward-priority` + 患者截面床位占用 | `API_CONFIRMED`（页面） | `BLOCKED` |

**页面完成度**：分子 13，分母 13，13/13=100.00%。仅表示路由与页面组件存在；真实数据端到端验证 0/13（`BLOCKED`）。`tests/*.test.ts` 20 个文件存在但本轮未运行，不能计为“测试已通过”。

## 3. API 完成度明细（17/17 = 100.00%）

| # | 路由 | 方法 | 用途 | 数据依赖 | 结构状态 | 真实联调 |
|---:|---|---|---|---|---|---|
| 1 | `/api/patients` | GET | 患者列表（宿主授权范围） | Java `patients` / `patient-card` | `API_CONFIRMED` | `BLOCKED` |
| 2 | `/api/patients/[id]` | GET | 患者详情装配 | `clinical-data` + `sepsis-assessment` + `icu05-bundle` + 预警 | `API_CONFIRMED` | `BLOCKED` |
| 3 | `/api/patients/[id]/scores` | GET | 评分/评估 | 观测 + 本地 SOFA/规则 | `API_CONFIRMED` | `BLOCKED` |
| 4 | `/api/patients/[id]/observations` | GET | 观测时序 | `clinical-data`（`sepsis_clinical_observation` 缺失，`BLOCKED`） | `API_CONFIRMED` | `BLOCKED` |
| 5 | `/api/alerts` | GET | 预警列表 | Java `/api/v1/alerts` | `API_CONFIRMED` | `BLOCKED` |
| 6 | `/api/alerts/[id]` | PATCH | 预警处置（复核） | Java `POST /alerts/{id}/review`（DOCTOR 角色/幂等/版本） | `API_CONFIRMED` | `BLOCKED` |
| 7 | `/api/timeline` | GET | 时间轴事件装配 | 观测/预警/评分本地装配 | `API_CONFIRMED` | `BLOCKED` |
| 8 | `/api/replay` | GET | 回放数据 | 本地装配 + 演示种子 | `API_CONFIRMED`（页面） | `DEMO_ONLY`/`BLOCKED` |
| 9 | `/api/department` | GET | 科室分析/床位统计 | 患者截面/`ward-priority` | `API_CONFIRMED` | `BLOCKED` |
| 10 | `/api/quality` | GET | 质控统计 | quality 三接口（未配置返回 503） | `API_CONFIRMED` | `BLOCKED` |
| 11 | `/api/data-quality` | GET | 数据质量自检 | 观测/患者/预警装配 | `API_CONFIRMED` | `BLOCKED` |
| 12 | `/api/risk` | GET | 7 任务风险规则 | 本地趋势规则 + `models/status` | `API_CONFIRMED` | `BLOCKED` |
| 13 | `/api/agent` | GET/POST | AI Agent 状态/问答 | `AGENT_API_BASE_URL`（未配置） | `API_CONFIRMED` | `BLOCKED` |
| 14 | `/api/realtime/stream` | GET | 实时事件 SSE | 真实模式 503 `realtime_not_configured`；仅 Demo SSE | `DEMO_ONLY`（真实流） | `BLOCKED` |
| 15 | `/api/datasource` | GET | 数据源/联调状态 | 本地注册表 + 探活 | `API_CONFIRMED` | 平台路由（宿主环境未验证） |
| 16 | `/api/host/session` | GET/POST/DELETE | 宿主会话上下文 | iframe `postMessage` + 宿主校验 | `API_CONFIRMED` | `BLOCKED`（真实宿主未接入） |
| 17 | `/api/host/permission` | POST | 宿主权限校验端点 | 宿主授权服务（`HOST_AUTH_VERIFY_URL` 未配置） | `API_CONFIRMED` | `BLOCKED` |

**API 完成度**：分子 17，分母 17，17/17=100.00%。14 个临床/数据依赖路由真实联调 0/14；3 个平台路由（`datasource`、`host/session`、`host/permission`）结构存在但真实宿主授权环境未接入。

---

## 4. 20 项功能数据覆盖与状态总表

> 说明：`SmartCare ✓` 与 `DataCenter ✓` 分别表示该功能核心数据域在对应库中有真实数据支撑；字段映射 ✓ 依据见 §5。多数功能的真实端到端仍为 `BLOCKED`。

| # | 功能 | 页面/入口 | SmartCare 源数据 | DataCenter 源数据 | SmartCare ✓ | DataCenter ✓ | 字段映射 ✓ | 状态标记 | 关键证据/缺口 |
|---:|---|---|---|---|:---:|:---:|:---:|---|---|
| ① | 患者总览 | `/` | `patient` 29,467（admitted 124）；`configBed` 161；`department` 12；`alert_records`；`icu_monthly_summary` | `VI_ICU_ZYBR` 25,265（在科 127）；`ZYYZ`；`EXAM_ITEM_20261116` | ✓ | ✓ | ✓ | `REAL_CONFIRMED` / `API_CONFIRMED` / `BLOCKED` | 总览数据存在；真实 API/宿主授权未联调 |
| ② | 患者详情 | `/patients/[id]` | `patient` 全量主档；`bedside`；`score`；`drugExe`；`nurseRecords`；`tubeExe` | `ZYBR`；`ZYYZ`；`EXAM*`；`REPORT`；`PATOPER`；`HSZ_YYZXJL` | ✓ | ✓ | ✓ | `REAL_CONFIRMED` / `API_CONFIRMED` / `BLOCKED` | `patient-card` 字段映射较全；真实接口未联调；历史 stay 不可指定 |
| ③ | 生命体征时序 | `/monitor` | `bedside` 62,544,156；在院 124/124；HR/SpO₂/RR/NIBP-S/D/T 各 124/124 | 无生命体征/监护集合 | ✓ | — | ✓ | `REAL_CONFIRMED`（源）/ `API_CONFIRMED`（契约）/ `BLOCKED` | 参数映射 15/15；但 `sepsis_clinical_observation` 不存在，源到契约桥接缺失 |
| ④ | GCS/RASS/疼痛/Braden 评分 | `/patients/[id]`、`/organ` | `score`：GCS valid 1,071,530；RASS 149,810；painScore 206,646；Braden 95,470；在院 GCS 66/124 | 无评分集合 | ✓ | — | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（RASS/疼痛/Braden 接入） | 真实观测仅 `GCS` 编码；RASS/疼痛/Braden 无观测编码/后端接口 |
| ⑤ | SOFA/qSOFA 评分 | `/organ`、`/risk` | `score.sofa` 1,597（1,282 人，在院 1 人 1 条）；qSOFA 分项在 `bedside`/`score_records` | 无 | ✓ | — | — | `REAL_CONFIRMED`（源）/ `API_CONFIRMED`（本地纯函数）/ `BLOCKED` | 后端 `sepsis-assessment.sofa` 恒 null；本地 SOFA 缺呼吸支持/升压药剂量/尿量完整窗；`score.sofa` 不能替代实时计算 |
| ⑥ | APACHE II 评分 | 无独立页面 | `score.apacheII` 11,852（6,085 人；在院 19/124；total 0~47 全数值） | 无 | ✓ | — | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（计算/接口/页面） | Dashboard 无 APACHE II 计算与接口；源表仅历史评分记录 |
| ⑦ | 检验趋势 | `/labs` | 仅 `bGATemp` 血气（见 ⑨）；核心检验不在 SmartCare | `EXAM_ITEM_20261116` 2,417,367（5,482 人）；乳酸 40,940、肌酐 26,485、胆红素 39,472、血小板 98,497；在院 乳酸 104/124 等 | — | ✓ | ✓ | `REAL_CONFIRMED`（源）/ `API_CONFIRMED`（契约）/ `BLOCKED` | 映射编码 LACTATE/CREA/TBIL/PLT/PF_RATIO；`clinical-data` 真实返回未验证 |
| ⑧ | 检查报告 | 患者工作台 | 无 | `REPORT` 173,381（conclusion 133,149；在院 110/124）；`EXAM` 732,566 | — | ✓ | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED` | 无检查报告接口/映射 |
| ⑨ | 血气分析 | `/labs`、患者工作台 | `bGATemp` 111,021（在院 57/124，1,713 条；2023-08-29~2026-11-16） | `EXAM` 血气 top 35,847 等；`EXAM_ITEM_20261116` PH 32,177、P/F 24,071、LAC 40,884 | ✓ | ✓ | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（完整血气项目映射） | `PARAMETER_CODE_MAP` 仅含 PF_RATIO，无 PO2/PCO2/PH；`bGATemp` 仅 `mrn` 关联；5 样本时间/项目对齐不等于全量 |
| ⑩ | 出入量/尿量 | 患者工作台 | `bedside` 尿量 `param_niaoLiang` 117/124（8,429）；`in_day/out_day`；`configParam` 静脉入量等；patient-card `io*` 24h 汇总 | 无 | ✓ | — | ✓ | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（时序聚合） | 仅 `URINE_OUTPUT` 映射；24h 汇总未映射、禁止拆造时序；出入量平衡计算未实现 |
| ⑪ | 医嘱与用药执行 | 患者工作台 | `drugExe` 2,343,852（在院 103/124，41,184）；`nurseOrder` 357,170；`nurseOrderExe` 4,041,651 | `ZYYZ` 8,562,033（在院 124/124）；`HSZ_YYZXJL` 3,619,551（在院 123/124） | ✓ | ✓ | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（接口） | 无已证实接口；干预契约未映射；医嘱/执行≠给药剂量，`exeTime` 缺失 698,236（19.29%） |
| ⑫ | 护理记录/护理提醒 | 患者工作台 | `nurseRecords` 919,337（在院 124/124）；`nurse_reminders` 220,900（在院 124/124）；`criticalValue` 14,285 | `HSZ_YYZXJL` 3,619,551（护理执行；在院 123/124，51,302） | ✓ | ✓ | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`（接口） | 无护理记录/提醒接口；提醒 `score_type` 含 NURSE_TURNING_HIGH 等；未接入 |
| ⑬ | 置管/导管与设备绑定 | 患者工作台/监护 | `tubeExe` 76,428（在院 95/124，794）；`deviceBind` 5,031（在院 53/124，70）；`deviceOnline` 364；`deviceCap` 14,796,259；`prone_session` 111 | `PATOPER` 5,448（在院 24/124，26）；CRRT 5、气管切开 193、纤支镜 13、气管插管 0、CVC 0、俯卧位 0 | ✓ | — | — | `REAL_CONFIRMED`（源）/ `NOT_IMPLEMENTED`；CRRT 专有 `NOT_IMPLEMENTED` | CRRT 真实治疗/剂量无专有集合；`PATOPER` 不能替代；设备扩展真实模式为空 |
| ⑭ | 脓毒症评估/感染性休克识别 | `/sepsis`、`/risk` | `diseaseDiagnosis` 517、`infectionShock` 97、`infectionShockV2` 30、`DanBZYujing` 28,488；均为陈旧/稀疏，在院 0 | `ZYBR.ruYuanDiagnose` 关键词 661/25,265；`ICD` 脓毒/休克匹配 121；无结构化感染事件/培养结果 | — | — | ✓ | `API_CONFIRMED`（`sepsis-assessment` 契约）/ `REAL_CONFIRMED`（源陈旧稀疏）/ `BLOCKED` | Java 评估仅 `screeningStatus/qsofa/findings`，`sofa=null`、无感染确诊；`lib/sepsis.ts` 所需 `infectionPaired/suspectedInfectionHour` 无真实来源 |
| ⑮ | ICU-05 患者级 Hour-1 Bundle | `/sepsis` | `score_records` `sepsis_bundle_tracker` 542 条/211 患者；仅 2026-03-25~03-31；完成元素全 0 | 无 | — | — | ✓ | `API_CONFIRMED`（`icu05-bundle` 契约）/ `REAL_CONFIRMED`（源不完整）/ `BLOCKED` | 542 条 overdue_3h 526/overdue_1h 10/pending 6；`compliant_1h=true` 0、false 536、null 6；抗生素/乳酸/血培养 completed 0；无 `pending_review`；仅 7 天，判不完整 |
| ⑯ | ICU-05 质控统计 | `/quality` | `icu_monthly_summary` 1,151（ICU-05-1h/3h/6h 各 51 行，153 行；2025-01~2026-12）；`detail_cache` 1,547（ICU-05 明细 0） | `VI_ICU_QUALITY` 66 + `VI_ICU_QUALITY1` 13，仅 2 个院级指标，无 ICU-05 | ✓ | — | ✓ | `REAL_CONFIRMED`（源，含质量缺陷）/ `API_CONFIRMED`（契约）/ `BLOCKED`（严格口径联调） | 零分母 41 行，其中 8 行为 `value=0 & data_available=true` 违规；`pending_review_count` 84/153 行；`formal_*` 仅 9/153 行；汇总/科室行不一致；无 `ruleVersion`；DataCenter 不能补 |
| ⑰ | 风险预警/预警中心 | `/alerts`、`/` | `alert_records` 8,268（在院 124/124，7,563）；`nurse_reminders` 220,900；`criticalValue` 14,285；`conventionalWarnRecord` 8,723；`alert_rules` 11；`alert_outcomes` 0 | 无预警集合 | ✓ | — | ✓ | `REAL_CONFIRMED`（源）/ `API_CONFIRMED`（契约）/ `BLOCKED` | 真实预警权威归 Java `/api/v1/alerts`；源 `alert_records` 与其实体对应未证实；`alert_outcomes` 空 |
| ⑱ | 时间轴/回放 | `/timeline`、`/replay` | `bedside`、`score`、`drugExe`、`nurseRecords`、`tubeExe`、`alert_records` 时序；在院 124/124 有记录 | 主表时序可作候选但未映射 | ✓ | — | — | `REAL_CONFIRMED`（源）/ `DEMO_ONLY`（完整回放）/ `BLOCKED` | 无专用时间轴/回放接口；`patient-card` 模式无时序；历史 stay 不可指定；真实数据滞后 31~39 天 |
| ⑲ | 科室分析/床位统计 | `/department` | `department` 12（含 1 脏）；`configBed` 161 床/11 科室（无状态字段）；在院 124，占用 124/161=77.02%，空床 37 | `VI_ICU_ZYBR` 在科 127/11 科室；`KSXX` 1,360（11 行匹配）；`YLZ` 262（0 行匹配） | ✓ | ✓ | ✓ | `REAL_CONFIRMED`（源）/ `API_CONFIRMED`（代码）/ `BLOCKED` | 真实空床/实时床位状态无字段（须由患者截面推导）；流量指标真实模式恒 null；`KSXX`/`YLZ` 编码体系不一致（11/1,360、0/262） |
| ⑳ | AI 辅助与模型预测 | `/ai`、`/risk` | AI 相关日志存在（`ai_monitor_logs` 61,262、`pulse_events` 22,102、`clinical_tasks` 10,431、`llm_call_logs` 2,880、`integrated_risk_reports` 641 等）但 Dashboard 未映射；模型仅 `score_records` 7 天片段 | 无 AI/模型/特征集合 | — | — | — | `NOT_IMPLEMENTED` / `BLOCKED` | `model.prediction` 真实模式恒 null；`AGENT_API_BASE_URL` 未配置；`/api/agent` 仅路由与抽象；无特征/版本/性能/上线证据；不能把规则或 LLM 当模型预测 |

**计数复核**：
- SmartCare ✓：①、②、③、④、⑤、⑥、⑨、⑩、⑪、⑫、⑬、⑯、⑰、⑱、⑲ = **15/20 = 75.00%**。
- DataCenter ✓：①、②、⑦、⑧、⑨、⑪、⑫、⑲ = **8/20 = 40.00%**。
- 字段映射 ✓：①、②、③、⑦、⑩、⑭、⑮、⑯、⑰、⑲ = **10/20 = 50.00%**。
- 未覆盖 SmartCare 的 5 项：⑦检验趋势、⑧检查报告、⑭脓毒症评估/感染性休克识别、⑮ICU-05 患者级 Bundle、⑳AI 辅助与模型预测。其中 ⑮ 在 SmartCare 有 542 条记录，但完成分项全 0、仅 7 天，不能判为有效支撑；⑳ 的 AI 日志不等于可接入的模型/Agent 能力。

---

## 5. 字段映射完成度明细（10/20 = 50.00%；观测参数级 15/15 = 100.00%）

按“真实适配器/接口契约中已存在字段映射”的功能域统计（与内部命名对应）：

| # | 映射域 | 对应 20 项功能 | 已映射内容/契约 | 证据 | 状态 |
|---:|---|---|---|---|---|
| 1 | 患者列表 | ① | Java `patients` DTO → `externalPatientId/label/bed/admittedAt/version`；`patient` 映射 | `lib/adapters/mapping.ts`；`lib/identity.ts` | `API_CONFIRMED` |
| 2 | 患者详情 patient-card | ② | `patient-card` 主档/标签/风险/床位/诊断/时间；`LEGACY` 不映射隐私字段 | `mapPatientCardDashboard` | `API_CONFIRMED` |
| 3 | 生命体征 | ③ | `clinical-data` 观测 DTO → 标准化指标/单位/时间/来源/质量；15 个 `MetricCode` | `PARAMETER_CODE_MAP`（21 编码→15 指标）、`convertUnit` | `API_CONFIRMED` |
| 4 | 检验指标映射 | ⑦（含 ⑨ 的 P/F） | `LACTATE/CREA/TBIL/PLT/PF_RATIO` 等编码与单位换算 | `PARAMETER_CODE_MAP`、`convertUnit`、`PLAUSIBLE` | `API_CONFIRMED` |
| 5 | 出入量（`URINE_OUTPUT`） | ⑩ | 仅尿量编码/单位换算（mL/h 小时桶）；24h 汇总未映射 | `PARAMETER_CODE_MAP` | `API_CONFIRMED`（仅该编码） |
| 6 | 脓毒症评估 | ⑭ | Java `sepsis-assessment`：`screeningStatus` → `sepsis`、`qsofa`、`ruleVersion`、`findings`、`missingFeatures`；`sofa` 恒 null | `mapBackendAssessment` | `API_CONFIRMED` |
| 7 | ICU-05 Bundle 患者级 | ⑮ | Java `icu05-bundle`：`status/statusLabel/ruleVersion/windows[].state/message` | `mapBackendAssessment`/适配器 | `API_CONFIRMED` |
| 8 | 风险预警 | ⑰ | Java `alerts` 列表/处置：`patientId/encounterId/bed/kind/severity/status/time/evidence/version`；`reviewedBy/reviewedAt` | `mapSepsisJavaAlerts`；`POST /alerts/{id}/review` | `API_CONFIRMED` |
| 9 | 质控统计 | ⑯ | quality 三接口转发；新透传字段 `strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`；旧响应回退分项区隔 | `lib/quality-adapter.ts` | `API_CONFIRMED`；真实返回 0/9 `BLOCKED` |
| 10 | 科室优先级/模型状态 | ⑲（`ward-priority`）；⑳仅状态 | `ward-priority` 映射；`models/status` 映射 `available/detail/version`；模型 `prediction` 恒 null | `lib/adapters/index.ts`、`mapModelStatus` | `API_CONFIRMED`（状态）；预测 `NOT_IMPLEMENTED` |

**观测参数级**：Dashboard 15 个 `MetricCode`（`hr/sbp/dbp/map/rr/spo2/temp/gcs/lactate/creatinine/bilirubin/platelets/pfRatio/urine/fio2`）均出现在 `PARAMETER_CODE_MAP`：15/15=100.00%。但 `sepsis_clinical_observation` 集合在 SmartCare/DataCenter 均不存在，契约到真实返回为 `BLOCKED`；ICU-05 新透传 9 字段契约完整（9/9），真实返回 0/9 已证实（`BLOCKED`）。

**未计入映射的 10 项**：④评分（RASS/疼痛/Braden 无映射；GCS 已有部分）、⑤SOFA（后端无自动评分）、⑥APACHE II、⑧检查报告、⑨血气完整项目（仅 P/F 部分）、⑪医嘱与执行、⑫护理记录/提醒、⑬置管/设备、⑱时间轴/回放（无专用接口，本地装配）、⑳AI 预测/Agent 数据（仅模型状态映射，不计；Agent Provider 抽象非数据字段映射）。⑲计入而 ⑳不计，故映射合计 10/20；若把 `models/status` 计入 ⑳ 而不计 ⑲，总数仍为 10，本文采用 `ward-priority` 归属 ⑲ 的口径。

---

## 6. 源库数据覆盖要点（按数据域）

### 6.1 SmartCare（259 集合：199 非空 / 60 空）

- 核心大表：`bedside` 62,544,156；`deviceCap` 14,796,259；`score` 4,464,341；`nurseOrderExe` 4,041,651；`drugExe` 2,343,852；`nurseRecords` 919,337；`nurseOrder` 357,170；`nurse_reminders` 220,900；`bGATemp` 111,021；`tubeExe` 76,428；`score_records` 34,688；`DanBZYujing` 28,488；`criticalValue` 14,285；`conventionalWarnRecord` 8,723；`alert_records` 8,268；`deviceBind` 5,031；`diseaseDiagnosis` 517；`deviceOnline` 364；`prone_session` 111；`infectionShock` 97；`infectionShockV2` 30。
- 患者主档：`patient` 29,467；状态 `discharged` 24,232 / `invalid` 5,085 / `admitted` 124 / `wait_discharged` 21 / `wait_admitted` 3 / `invaild` 1 / `valid` 1；在院 124 覆盖 11 个科室。
- 评分：`score` 时间 2023-07-09~2026-12-10；`scoreType` 空 2,306,895（51.67%）；在院任意评分 124/124、GCS 66/124、APACHE II 19/124、SOFA 1/124。
- 质检/预警/AI 日志集合存在但未接入 Dashboard；`sepsis_clinical_observation` 不存在。

### 6.2 DataCenter（23 集合：22 非空 / 1 空）

- 患者与就诊：`VI_ICU_ZYBR` 25,265（去重 pid/mrn 25,263；在科 127，出科 25,138）；`ZYYZ` 8,562,033；`HSZ_YYZXJL` 3,619,551；`EXAM` 732,566；`EXAM_ITEM` 55,471；`EXAM_ITEM_20261116` 2,417,367；`REPORT` 173,381；`PATOPER` 5,448；`ICD` 46,590；`YPXX` 6,825；`KSXX` 1,360；`YLZ` 262；`QUALITY` 66；`QUALITY1` 13。
- 无生命体征/波形/护理记录/设备/CRRT 专有/AI 模型集合；`VI_ICU_BLOOD_SUPPLY` 为空。
- 主要时间范围：主表 `ZYBR.inPatientTime` 2020-10-14~2026-11-16；`ZYYZ.orderTime` 2020-10-14~2026-11-16；`HSZ.checkTime` 2023-05-31~2026-11-18；`EXAM.authTime` 2024-06-19~2026-11-16；`EXAM_ITEM_20261116.authTime` 2026-03-17~2026-11-16；`REPORT.examTime` 2011-01-03~2026-11-16。

---

## 7. 临床计算完成度明细（7/10 = 70.00%）

| # | 验算域 | 实现位置 | 规则/口径 | 是否计入 | 真实端到端证据 |
|---:|---|---|---|:---:|---|
| 1 | 生命体征/趋势阈值 | `lib/clinical-engine.ts`（early-warning 规则） | 阈值/趋势规则输出证据与级别 | ✓ | `API_CONFIRMED`（代码）；未真实联调 |
| 2 | GCS/意识 | `lib/clinical-engine.ts`、`lib/workspace-data.ts` 等 | GCS 阈值/意识状态派生 | ✓ | 同上 |
| 3 | SOFA 纯函数 | `lib/sofa.ts` | 6 子项；缺失不计分；不完整标记 partial/下限；`METRICS` 输入 | ✓ | 有测试文件；未运行；真实输入不全 `BLOCKED` |
| 4 | 脓毒症规则（Sepsis-3） | `lib/sepsis.ts` | 培养-抗生素配对、48h 窗、SOFA 基线峰值差 ≥2、乳酸/MAP/尿量分层 | ✓ | 依赖 `infectionPaired/suspectedInfectionHour`，真实无来源 `BLOCKED` |
| 5 | ICU-05 严格分母 | `lib/icu05-denominator.ts` | `pending_review` 不进正式分母单列；不可评估/缺失独立；分母 0/null 返回 null 抑制；分项不全抑制；`reconcileIcu05Aggregate` | ✓ | 有测试文件；源表仅 9/153 行具 formal_* 拆分，真实 `BLOCKED` |
| 6 | 质控分母完整性校验 | `lib/quality-adapter.ts` | 新透传字段校验/旧形状回退；分项不全或分母 0 抑制不显示 0%；保留 `ruleVersion` 口径 | ✓ | 上游未配置/未联调 `BLOCKED` |
| 7 | 科室统计/床位使用率 | `lib/department-stats.ts` | 床位占用/空床/使用率由患者截面计算；真实流量指标为 null 不造数 | ✓ | 床位 124/161=77.02% 可在源库复算；真实接口 `BLOCKED` |
| 8 | APACHE II 评分计算 | 无 | 无计算/接口/页面 | ✗ | `NOT_IMPLEMENTED`；仅源库历史评分 11,852 条 |
| 9 | 出入量/尿量时序聚合 | 无（仅字段级映射） | 无小时桶聚合/平衡/24h 尿量完整窗 | ✗ | `NOT_IMPLEMENTED`；`URINE_OUTPUT` 映射不等于计算完成 |
| 10 | 真实 ML/风险预测 | `lib/risk-view.ts` 仅规则 | `model.prediction` 恒 null；7 任务趋势规则为规则评估 | ✗ | `NOT_IMPLEMENTED`；`BLOCKED` |

**临床计算**：分子 7（#1~#7），分母 10，7/10=70.00%。**未实现 3 项**：APACHE II、出入量/尿量时序聚合、真实 ML/风险预测。所有实现均未做真实数据端到端验证（0/10）。

---

## 8. 实时监护完成度明细（0/3 = 0.00%；数据就绪 3/6 = 50.00%）

### 8.1 端到端能力（0/3）

| # | 能力 | 现状 | 证据 | 计入 |
|---:|---|---|---|:---:|
| 1 | 真实实时流 | `/api/realtime/stream` 真实模式返回 503 `realtime_not_configured`；仅 Demo SSE | `lib/realtime.ts`、路由 | ✗ |
| 2 | 设备/高频数据接入映射 | `deviceCap` 14.8M、`deviceOnline` 364、`deviceBind` 5,031；Dashboard 真实模式扩展数据空，无高频参数映射 | `lib/workspace-data.ts`、适配器 | ✗ |
| 3 | 实时告警推送 | 无推送服务；`alert_records` 未接入，预警权威 Java 轮询接口未联调 | `lib/realtime.ts`、`lib/integration-status.ts` | ✗ |

### 8.2 数据就绪检查（3/6）

| # | 检查项 | 结果 | 证据 | 计入 |
|---:|---|---|---|:---:|
| 1 | 连续生命体征/床旁时序真实记录 | 存在 | `bedside` 62,544,156；在院 124/124 | ✓ |
| 2 | 设备绑定/在线/高频采集数据 | 存在 | `deviceBind` 5,031；`deviceOnline` 364；`deviceCap` 14,796,259 | ✓ |
| 3 | 心跳/提醒/预警事件数据 | 存在 | `alert_records` 8,268；`nurse_reminders` 220,900；`criticalValue` 14,285 | ✓ |
| 4 | 真实实时推送服务/接口 | 不存在/未配置 | 真实模式 503；仅 Demo SSE | ✗ |
| 5 | 高频/波形参数进入 Dashboard 观测契约 | 未映射 | `PARAMETER_CODE_MAP` 仅 15 临床指标；无 `deviceCap.code` 映射 | ✗ |
| 6 | 数据新鲜度/时间可信 | 不满足 | 主表滞后 31~39 天；`bedside` 未来 966 条；`nurseRecords` 未来 1 条 | ✗ |

**实时监护**：端到端 0/3=0.00%；数据就绪 3/6=50.00%。数据存在不等于实时能力完成。

---

## 9. AI 功能完成度明细（1/6 = 16.67%）

| # | AI 能力 | Dashboard 现状 | 证据 | 计入 |
|---:|---|---|---|:---:|
| 1 | LLM 患者问答 / Agent 调用 | 路由 `GET/POST /api/agent` + Provider 抽象/校验/超时/未配置 503 契约完成；`AGENT_API_BASE_URL` 未配置，真实调用不可用 | `lib/ai-provider.ts`、`app/api/agent/route.ts` | ✓（仅契约/路由；真实 `BLOCKED`） |
| 2 | RAG 指南/制度知识库问答与引用校验 | 未实现（无知识库接口/引用来源；Java 侧 `KnowledgeBase`/`CitationEvidenceGuard` 不在 Dashboard 路径） | 审计范围无接口/映射 | ✗ |
| 3 | LLM 预警解释生成 | 未实现（预警解释/预警中心为规则/原文字段；无 LLM 生成接口） | `lib/adapters/mapping.ts`、`lib/risk-view.ts` | ✗ |
| 4 | SBAR/病程草稿 AI 生成与审核回写 | 未实现（AI 台“SBAR 交班（规则草稿）”为本地规则拼装，非 AI；无草稿审核/回写接口） | `lib/ai-features.ts（原 ai-workspace 规则拼装已删除）` | ✗ |
| 5 | 机器学习风险预测（7 任务） | 未实现（`model.prediction` 恒 null；`models/status` 仅状态映射；仅趋势规则） | `lib/risk-view.ts`、`mapModelStatus` | ✗ |
| 6 | 多 Agent 编排/工具调用/审计 | 未实现（无编排/审计接口；源库 `clinical_tasks`/`llm_call_logs` 等未接入） | `lib/integration-status.ts` | ✗ |

补充：`/ai` 页面的本地规则分析（病情摘要、24h 变化、生命体征分析、检验分析、SOFA 解释、脓毒症解释、SBAR 规则草稿、预警分析）均有 `lib/ai-features.ts（原 ai-workspace 规则拼装已删除）` 实现，但它们是**确定性规则拼装**，不是 LLM/AI 端到端能力，故不计入 AI 功能完成度分子。源库 AI 日志集合（`ai_monitor_logs` 61,262、`llm_call_logs` 2,880、`integrated_risk_reports` 641 等）存在但无 Dashboard 映射，且无模型特征/版本/性能证据。

---

## 10. 页面/API 功能入口对应与限制（摘要）

- 13 个页面全部有路由与组件；页面 SSR 只输出骨架，数据在宿主授权后经 `AuthorizedData` 请求受保护 API（`docs/SSR_DATA_SECURITY.md`）。
- 页面 `kind` 参数覆盖：`ai/labs/monitor/organ/risk/sepsis` 等；`/patients/[id]` 为 15 页签工作台。
- 真实模式当前无可用医院后端：`CLINICAL_API_BASE_URL`/`QUALITY_API_BASE_URL`/`AGENT_API_BASE_URL` 未配置或不可达，`DATA_MODE=real` 未启用，宿主授权 `HOST_AUTH_VERIFY_URL` 未配置。
- 真实历史住院/stay 查询：Java 接口不支持指定 encounter，界面明示限制（`docs/FEATURE_CHECKLIST.md`）。
- 测试：`tests/*.test.ts` 共 20 个文件覆盖评分/规则/ICU-05 分母/映射/适配器/宿主授权/SSR/实时/AI 等，但本轮为只读审计未运行 `npm test`，不计为已通过。

## 11. 证据文件

- 源库聚合：`C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`
  - `db-overview.json`（含未脱敏样本，禁止外传）
  - `sc-metrics.json`、`sc-metrics2.json`、`dc-metrics.json`、`reconcile.json`、`extra.json`、`more.out`
  - 本轮补查脚本：`q9.js`、`q10.js`、`q11.js`、`q12.js`、`q13.js`、`q14.js`
- 代码证据：`app/**/page.tsx`、`app/api/**/route.ts`、`lib/adapters/`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/integration-status.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/department-stats.ts`、`lib/workspace-data.ts`、`lib/realtime.ts`、`lib/ai-provider.ts`、`lib/ai-features.ts（原 ai-workspace 规则拼装已删除）`、`lib/risk-view.ts`
- 同批报告：`DATABASE_AUDIT_REPORT.md`、`DATABASE_FIELD_MAPPING.md`、`DATA_RECONCILIATION_REPORT.md`、`MISSING_FEATURES.md`、`IMPLEMENTATION_ROADMAP.md`
