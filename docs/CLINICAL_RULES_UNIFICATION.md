# ICU-05 临床规则统一（第一轮）

已定临床决策：**严格口径，`pending_review` 不进正式分母、单独统计、
不混入完成率**。明确区分正式分母 / 正式完成 / 正式未完成 /
待人工审核 / 不可评估 / 数据缺失 / 不纳入。
规则引擎正式判定，LLM 不决定分母；`undetermined`≠正常，
`pending_review`≠完成，缺失≠阴性，DEMO 不冒充真实。

## dashboard 落地

- 单一模块 `lib/icu05-denominator.ts`：病例分类、聚合区隔、状态中文映射。
  页面禁止自行计算分母。
- `lib/quality-adapter.ts`：判定认规则源，只做口径区隔算术；
  分项不足无法区隔时抑制完成率并说明缺字段。
- `lib/icu05-window.ts`：MAP/乳酸窗口取值、补液三态、诊断匹配契约纯函数。
- `lib/display-text.ts`：统一中文缺失展示（未知/未采集/暂无数据/
  不可评估/待人工审核），禁止 null/undefined/NaN/Infinity 与缺失显示 0。

## 分母统一前后

| | 统一前 | 统一后 |
|---|---|---|
| 正式分母 | 规则源返回分母原样展示（active 含 pending），完成率整体抑制（K-01 未决） | 严格分母：confirmed（high_probability+probable）可评估者；pending 单列 |
| 完成率 | 恒抑制 | 分项足够区隔时 = 正式完成/严格分母；不足时抑制并说明缺字段；分母 0 不可评估 |
| 不可评估/缺失 | 未单独统计 | 单独计数展示，规则源未返回明说缺失 |
| 规则源原始分母 | 与正式分母混同展示 | 单独展示并标注 candidate_mode 与是否含 pending |

区隔精确性约束（审计核实）：quality 的 pending/high/probable 计数为
人工排除前口径，正式分母为排除后口径，分子只收旧休克确认且
finish=True 者。仅当 `excluded_den=0` 或规则源返回排除后 confirmed
分项时区隔才精确；否则抑制并列明缺「人工排除后分项计数」。
明细队列为候选∪旧休克确认且含人工排除者，与正式分母不一致，
不得用明细行数推算分母或 pending 已完成数。

## 逐项差异表（quality 原版 vs Java 移植 vs dashboard）

| 项 | quality 原版（规则源） | Java 移植 | dashboard 处理 | 结论 |
|---|---|---|---|---|
| pending 分母 | active 计入分母（candidate_rules.py:28；summary.py:136-146） | 无 pending_review 概念；疑似（K1∨K2）不计分母，确认须 K1∧K2（Icu05Rules.java:251-264）；看板分母 inPool、poolUnknown 单列 | 严格区隔/抑制 | 本体待改：quality 改 shadow 或分母定义；dashboard 已按严格口径 |
| 分子 | 旧休克确认且 finish=True，pending 完成不进分子（db.py:1523-1545） | 窗口 met 数；达标率 met/(met+notMet)，unknown/inProgress 不进比率分母（Icu05BoardService） | 完成数含 pending 未知时抑制 | 待本体返回 pending 完成分项 |
| MAP 阈值 | Bundle S3/C1 <70；候选休克信号 <65（两套用途） | MAP ≤65（MAP_LOW=65，本地 S3/C1 决策，Icu05Rules.java:25,234,413） | 本地 SOFA <70、休克分层 <65 分开标注 | 分叉待临床确认统一用途 |
| MAP 取值 | [T0,T0+6h] 最低值，仅无创，与文档「有创+无创」不符 | 窗口内最低值，含 IBP/NIBP 通道标注 | 窗口最低值契约函数 | 文档与代码不符，待本体修正 |
| 乳酸阈值 | K1 ≥2；候选 >2；C2 窗口最大 ≥4 | K1 ≥2；C2 ≥4 | 契约函数固化 | =2.0 边界两处不同，待确认 |
| 乳酸取值 | 初始值 ≤T0+1h 最新，无则窗内第一个；逐条不查 time 有混入风险 | K1 取已核实窗口内最大值，窗口未核实→不可判定 null（Icu05Rules.java:294-323） | initialLactate 契约 | 本体取数瑕疵待改 |
| 同时刻/间隔 | 无同时刻与间隔约束，MAP/乳酸/升压药跨数小时组合 | 补液默认完成取窗内最新乳酸与最新 MAP 分别判定，不要求同时刻；同刻冲突不默认 | 分别取值不要求同时刻（契约测试） | 保留现状，待临床确认 |
| 补液 | 1h 有记录即达标；3/6h 累计 ≥1500ml 固定量；量缺失按 0 判不足 | ≥1500ml、单袋 <100ml 不计、载体液排除、量不完整→null；乳酸<2 且 MAP>65 默认完成（主任规则） | 三态：量缺失→不可评估 | 缺失按 0 与原则冲突，本体待改 |
| 诊断匹配 | 无前五条截断；全历史诊断拼接无时间范围；I1 无否定词检查 | 只读前 5 条诊断（主任规则，InfectionText.java:17），否定/不确定/既往史分句分类 | 契约：时间范围+未知时间不可评估 | 历史诊断范围待临床确认 |
| K1 窗口 | 初始乳酸口径（上行）；休克确认 s3：K2 或 K1∧MAP<70 | K1 窗口须外部核实来源，未核实不可判定；确认须 K1∧K2 | 不本地正式判定 | 分叉待对账 |
| 升压药 | 字典宽口径+药名子串，不看剂量/时长/执行状态；unknown 可进 pending | 关键词+字典排除误分类，强心药不算升压药，动作序列判定在用/未知三态 | 剂量缺失→未知不按 0 | 本体状态推断待改 |
| 器官异常 | S1–S4 任一；候选另加 SOFA-2≥2 | S 项三态，缺失不折叠为 False | SOFA 分项展示完整性 | 待对账 |
| 规则版本 | CANDIDATE_RULE_VERSION=1.1.0 不进指标 API；Bundle 无版本号 | ICU-05 v3-local-k1-max-20261106 随响应 | 未返回显示未知并列缺失 | 本体须透传版本组合 |

## Java 审计节

Java 实现（icu-sepsis-intelligence `sepsis/Icu05Rules.java`、
`quality/Icu05BoardService.java`、`domain/InfectionText.java`）与
quality 原版的一致性结论：**三态判定、缺失不折叠、规则版本透传
优于原版；阈值与门控口径分叉**——MAP ≤65 vs 原版 <70、确认须
K1∧K2 vs 原版 s3（K2 或 K1∧MAP<70）、K1 窗口最大值且未核实
不可判定 vs 原版初始乳酸、诊断前五条 vs 全历史、补液量不完整
三态 vs 按 0 判不足。Java 看板达标率分母为 met+notMet，
unknown 单列不进比率，与严格口径方向一致；但其分母是本地候选
口径、非正式上报率（代码自述），不得与 quality 正式统计混算。
dashboard 患者级展示 Java 结果带 ruleVersion，科室正式统计只认
quality 规则源区隔结果，两套不混算。

Java 审计关键发现（本体待改）：
- 生产路径从不设置 K1 窗口起止/来源（Icu05SourceReader.collect），
  K1 恒不可判定，septic_shock 不可达，正式分母目前恒为 0；
  人工覆盖也被禁止绕过未确认 K1。0 分母不得解释为质量达标。
- 补液 actualInfusedMl 生产路径从未填充，3h/6h 量达标不可达，
  只能默认完成/未知/无记录未完成。
- 单病例 applicable=true 含 suspected_review，下游不得当分母标志；
  manualReviews.denominator 与正式 denominator 同名不同口径。
- 窗口率 met/(met+notMet) 排除未知/进行中，是可判定达标率，
  对外必须同时报 unknown/inProgress。
- B3 代码比较最新抗菌与最新培养，limitations 文档写首剂/首次，不一致。

## 本体待改清单（不擅自改其他仓正式规则）

quality（icu-quality-dashboard）：
1. `config/candidate_rules.py:28` CANDIDATE_ENGINE_MODE 改 shadow，
   或 `summary.py:_compute_icu05` 分母定义改为 confirmed 侧
   （high_probability+probable，排除后口径）。
2. 指标 API 返回排除后分项：confirmed/pending/不可评估/缺失计数、
   pending 已完成数、规则版本组合（candidate 1.1.0 + Bundle 开关）。
3. 乳酸/P/F 逐条时间过滤、MAP 有创通道、补液量缺失三态、
   诊断时间范围与否定词、升压药状态推断。
Java（icu-sepsis-intelligence）：MAP 阈值与 quality 对账（≤65 vs <70）、
K1 窗口核实来源落地、确认门控 K1∧K2 与 s3 对账、诊断前五条与
quality 全历史对账；对账前保持本地口径标注，不冒充正式规则源。

## 真实数据接口映射清单（只列可证实内容）

逐字段映射（来源系统/集合接口/字段名/类型/单位/时间字段/关联键/
空值含义/是否已在代码使用）、数据质量机制与逐域联调状态见
`docs/REAL_DATA_MAPPING.md`（与 `lib/integration-status.ts` 注册表一致）。
quality 新透传契约（strictDenominator/formalCompleted/formalIncomplete/
pendingReview/notEvaluable/dataMissing/rawDenominator/
denominatorComplete/ruleVersion，人工排除后严格口径）dashboard 已对齐：
分项齐全展示严格完成率，分项不全/不一致抑制，分母 0 不可评估，
pending 单列，不对上游二次计算临床判定。

| 数据 | 来源（已核实） | 关联键 | 单位/时间 | 缺失/异常/延迟/重复策略 |
|---|---|---|---|---|
| 患者基本信息 | Java `GET /api/v1/patients`（无年龄性别诊断住院号责任医生） | patientId/encounterId | admittedAt 可 null | 缺失显示未知；入科未知不参与时间轴 |
| 生命体征/时序 | Java `GET /api/v1/patients/{id}/clinical-data` | patientId | parameterCode/value/unit/eventTime/qualityStatus | 未知编码/单位/作废剔除计数；时效上限超时按缺失 |
| LIS 检验 | 同上时序（LACTATE 等；无肌酐/胆红素/血小板/尿量编码） | patientId | 同上 | 缺项 SOFA 不完整明示，不默认正常 |
| 脓毒症评估 | Java `sepsis-assessment`（engine 版本、asOf） | patientId | GET 有落盘副作用 | 按需调用不轮询；insufficient_data 不可评估 |
| ICU-05 Bundle | Java `icu05-bundle`（status/ruleVersion/windows） | patientId | 三态保留 | undetermined 不映射正常 |
| 质控正式统计 | quality `/api/indicators/list`、`/detail`、`/trend`（必填 period/part/year） | 周期+指标代码 | 分项计数见上 | 服务端转发；分项不足抑制完成率 |
| 预警处置 | Java `POST /api/v1/alerts/{id}/review`（DOCTOR+幂等+版本） | alert id | expectedVersion | 冲突 409 刷新重试；失败不假装成功 |
| 本系统持久化 | MongoDB 八集合（演示/真实分库） | 内部 id+外部映射 | — | 未配置本地文件标明；配置不可达 503 不降级 |
| 医嘱/护理记录 | 待现场联调确认（现有接口未证实） | 待确认 | 待确认 | 未接通明示，不编造 |
| 监护仪/呼吸机设备 | 待现场联调确认 | 待确认 | 待确认 | 未接入参数显示未接入，不补值 |

下一轮真实联调所需：Java 后端地址与令牌来源（DOCTOR 角色）、
科室范围、quality 服务地址与周期口径、Mongo 可达实例、
后端字段补齐确认（年龄性别诊断/升压药剂量/感染事件时序）、
评估 GET 副作用调用口径、ICU-05 本体分母与版本透传改造确认。


## 更新（第二轮 quality 本体改造）

quality 本体已实现严格口径分项透传（`scoring/strict_denominator.py`
唯一计算，人工排除后计数）：`strictDenominator` 只含
high_probability/probable 且完成状态可判定者，`pendingReview` 单列，
`notEvaluable`（未知状态/完成状态未知）与 `dataMissing`（状态缺失）
单列，`rawDenominator`=严格分母+待复核+不可评估+数据缺失，
`denominatorComplete=false` 时正式完成率抑制，分母为 0 时
`formalRate=null` 不返回 0.0，`ruleVersion` 透传。active 模式旧字段
`num/den/val` 已切严格口径；诊断计数仍为人工排除前口径保留兼容。
历史预聚合行无严格分项，须重建后齐全；真实联调仍未完成，
仍禁止启用 `DATA_MODE=real`。
