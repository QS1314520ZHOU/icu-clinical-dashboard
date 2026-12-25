# ICU Clinical Dashboard 真实临床落地实施路线图

- 生成日期：2026-12-25（UTC）
- 依据：只读审计 `SmartCare`（259 集合）与 `DataCenter`（23 集合）、Dashboard 现有代码与契约、`DATABASE_AUDIT_REPORT.md` 等 5 份同批报告。
- 边界：本路线图是**后续实施/联调计划**，本轮审计未修改任何数据库、配置或业务代码；所有源库数字为实测，不估算。
- 核心原则：
  1. **ICU-05 规则不可改**：`pending_review` 不进正式分母、单独统计；不可评估/缺失数据独立统计；分母为 0 或分项不完整不得显示 0%；区分原始分母与正式分母；保留规则版本与统计时间范围。
  2. **真实模式不直连 MongoDB**：Dashboard 经 `HttpClinicalAdapter` 访问 Java/patient-card/quality/agent 等 HTTP 服务；数据库只作上游数据源。
  3. **缺失≠正常/0/阴性**：不得造数、不得用 Demo 回退真实、不得把规则包装成 ML、不得把医嘱当执行、不得把汇总拆时序。
  4. **隐私最小化**：不映射/不展示/不记录 PII；真实接口/日志/缓存/导出均需去标识化。
  5. **端到端验收**：每个阶段以“真实环境可验证 + 分子/分母可复算 + 状态标记更新”为出口，不以页面/接口结构存在作为完成。

## 0. 当前基线（2026-12-25 审计）

### 0.1 九维度基线（分别统计，不合并）

| 维度 | 实测 | 目标方向 |
|---|---:|---|
| 页面完成度 | 13/13 = 100.00%（真实端到端 0/13） | 真实端到端逐页验收 |
| API 完成度 | 17/17 = 100.00%（临床/数据 14 个真实联调 0/14） | 真实联调逐接口验收 |
| SmartCare 数据覆盖率 | 15/20 = 75.00% | 补 ⑦⑧⑭⑮⑳ 的源或上游来源 |
| DataCenter 数据覆盖率 | 8/20 = 40.00% | 不强行用 DC 补生命体征；扩检验/检查/医嘱/报告映射 |
| 字段映射完成度 | 10/20 = 50.00%（观测参数级 15/15 = 100.00%） | 扩契约/编码/字段映射并真实联调 |
| 患者关联成功率 | 24,437/25,263 = 96.73%（反向 100.00%） | 锁定在院/住院期口径，防重复扇出 |
| 临床计算完成度 | 7/10 = 70.00%（真实端到端 0/10） | 补 APACHE II、出入量聚合、真实 ML 预测 |
| 实时监护完成度 | 0/3 = 0.00%（数据就绪 3/6 = 50.00%） | 建真实实时链路与高频映射 |
| AI 功能完成度 | 1/6 = 16.67% | 逐项实现并验收，区分规则/LLM/ML |

### 0.2 关键已确认事实（决定路线）

- 两个库合计 282 个集合；`SmartCare` 199 非空/60 空，`DataCenter` 22 非空/1 空。
- 源数据大量存在：`bedside` 62,544,156；`deviceCap` 14,796,259；`score` 4,464,341；`drugExe` 2,343,852；`nurseRecords` 919,337；`VI_ICU_ZYYZ` 8,562,033；`VI_ICU_HSZ_YYZXJL` 3,619,551；`VI_ICU_EXAM_ITEM_20261116` 2,417,367；`VI_ICU_REPORT` 173,381；`icu_monthly_summary` 1,151；`score_records` 34,688。
- 关键缺口：`sepsis_clinical_observation` 不存在；`pending_review`/严格口径在源表只 9/153 行有 `formal_*`、无 `ruleVersion`；`icu_monthly_summary` 零分母 41 行含 8 行违规 0%；57 行脏 `dept_code`；在院 124（SmartCare）vs 127（DataCenter）差 3 人；主表滞后 31~39 天；`bedside` 未来 966 条；`KSXX` 11/1,360、`YLZ` 0/262 科室码不匹配；CRRT/脓毒症结构化事件缺失；AI/ML 真实服务未配置/模型未上线。

## 1. 分阶段路线总览

| 阶段 | 主题 | 核心目标 | 出口门禁 |
|---|---|---|---|
| **P0** | 解除真实链路与数据正确性阻塞 | 真实环境联调可用；严格分母/在院/时间/隐私底线可验证 | 真实端到端验收通过；关键口径有书面确认；0 分母/分项不全不显示 0%；有真实接口返回样例 |
| **P1** | 补齐核心临床数据域与功能接口 | 检验/血气/报告、评分、医嘱/护理、设备/置管/CRRT、出入量、脓毒症/休克、Bundle、时间轴 | 对应功能真实可用且通过验收；映射与计算维度提升；源数据缺口由上游正式接口/数据源补齐 |
| **P2** | 实时监护、AI/ML 与持续治理 | 真实实时推送、Agent/RAG、经过验证的 ML、字典/清洗/测试运维 | 实时/AI 端到端验收；模型经离线+影子验证；测试/监控/隐私审计常态化 |

> 不给出“日期承诺”以避免无依据估算；每阶段按出口门禁推进，可并行但不跳过 P0 门禁。

---

## 2. P0：解除阻塞、保证“展示出来的数字是对的”

### P0-1 真实环境与宿主授权联调（阻塞全部页面/API）
- **事项**：配置 `CLINICAL_API_BASE_URL`、`CLINICAL_API_KIND`、`QUALITY_API_BASE_URL`、`HOST_AUTH_VERIFY_URL`、`HOST_ALLOWED_ORIGINS`、令牌传递；完成 Java 脓毒症后端、patient-card、quality 服务探活；真实 iframe 宿主授权链路联调；确认科室范围。
- **验收**：
  - `GET /api/datasource` 逐域状态变为“已连接”而非“代码完成未联通”；真实模式 `DATA_MODE=real` 可启用且无 Demo 回退；
  - 13 个页面、14 个临床/数据 API 全部在真实环境跑通（真实端到端 13/13、14/14），宿主授权拒绝/过期/越权用例通过；
  - 真实数据带 `asOf`、来源、规则版本（如适用）与 DEMO 标识隔离。
- **影响指标**：页面/API 由“结构完成”转为“真实端到端可验证”；其他所有 P0/P1 的前置。
- **状态**：`BLOCKED` → 完成后可标 `API_CONFIRMED` + 真实联调通过证据。

### P0-2 ICU-05 严格分母与质控接口验收（最高优先级正确性）
- **事项**：
  1. 要求 quality 服务部署严格分母版并实际返回新透传 9 字段：`strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`；
  2. 书面确认 `icu_monthly_summary.candidate_mode=active` 与 `formal_*` 的语义关系、`pending_review_count` 在 144 行缺失字段时的处理、统计时间范围来源；
  3. 对源表 8 行 `denominator=0 & value=0 & data_available=true`、41 行零分母、57 行脏 `dept_code`、2026-10/11/12 汇总行与科室行不一致等逐项给出修复或契约层校验；
  4. 确认 `pending_review` 的分类/展示、不可评估/缺失单列、分母 0 时前端不显示 0%、分项不完整时抑制完成率并说明缺失字段。
- **验收样例（必须可复算）**：
  - 2026-08~10 的 9 行汇总：`192/76`、`191/68`、`177/75`（formal_included/formal_pending）与源 `denominator=formal_included_count` 一致；显示正式完成率时 pending 单列；
  - 2026-10 1h 汇总 177/1 与 3439 99/1、2927 35/0 的维度差异被正确标注/不混加；2026-11 1h 3439 的 0/0 不显示 0% 而显示“不可评估/数据不足”；2026-12 1h 汇总 0/0 同样抑制；
  - `ruleVersion`、统计周期 `period`、原始分母/正式分母在页面与 API 均可见；
  - DataCenter `VI_ICU_QUALITY`/`QUALITY1` 仅院级 2 指标的边界明确，不用于 ICU-05。
- **影响指标**：⑯ICU-05 质控统计；临床计算第 5/6 项真实端到端；严格口径 `BLOCKED` 解除。

### P0-3 定位/补齐 `sepsis_clinical_observation` 与观测契约（真实观测前提）
- **事项**：
  1. 与 Java 上游确认 `sepsis_clinical_observation` 实际存储/写入链路；若在未授权库，按合规流程申请联调环境而不是扩大扫描；若不使用该集合，正式修订 `docs/REAL_DATA_MAPPING.md` 与接口来源；
  2. 真实调用 `GET /api/v1/patients/{id}/clinical-data?hours=72`，确认 21 个上游编码→15 指标的返回情况，特别是 `CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/FIO2`；
  3. 验证 `lib/adapters/mapping.ts` 的剔除/计数逻辑：未知编码、未知单位、未来时间（>asOf+5min）、非法/1970 时间、作废 `qualityStatus=invalid`、`context_only`、`encounterLinkStatus=unconfirmed`、生理不合理值、重复/冲突、入库延迟 >360min；
  4. 检查源库候选参数桥接：SmartCare `bedside` 的 `param_*` 到观测编码；明确 `param_TiWei` 是体位不得映射体温；`param_XiYangNongdu` 单位空需确认；`param_score_gcs_obs` 结构确认；`URINE_OUTPUT` 小时桶口径确认。
- **验收**：
  - 真实接口返回样例具备 15 指标映射与来源/单位/时间字段；至少覆盖已确认上游产生的 HR/SBP/DBP/MAP/RR/SPO2/TEMP/GCS/LACTATE，其余编码逐一给“返回/未返回”结论；
  - 页面展示真实 `asOf` 截面；异常记录被剔除并计数展示，不静默当正常；
  - 当前 `bedside` 滞后/未来时间问题由后端同步与清洗解决或在契约层稳定剔除并说明（见 P0-5）。
- **影响指标**：③生命体征、④GCS、⑤SOFA、⑦检验趋势、⑩尿量、⑱时间轴/回放的基础；字段映射完成度从 10/20 向更多提升。

### P0-4 在院/床位/科室权威口径确认
- **事项**：确认在院权威口径（SmartCare `admitted` 124 vs DataCenter 在科 127 的 3 人差异：2964 2 人 + 3409 1 人；SmartCare 侧为 1 `invalid` + 2 `wait_admitted`）；明确 `patient.status` 拼写 `invaild`/`valid` 的处理；确认床位由在院患者截面推导（124/161=77.02%、空床 37）而非 `configBed` 状态字段；确认 `department` 占位脏行过滤；明确 `KSXX`/`YLZ` 科室/医疗组映射方案（当前 11/1,360、0/262 匹配，不可直接使用）。
- **验收**：
  - 真实接口返回的在院人数与科室分布有唯一权威来源，与源库差异有解释记录；床位占用/空床/分科室占用率（37.50%~93.55%）可从真实 API 复算；
  - 流量指标（入科/转科/出科/转出）若上游无接口，真实模式继续返回 `null` 并说明，不得推算；`avgLosDays` 缺失计数可见；
  - 科室/医疗组字典有映射表或改用上游权威字典。
- **影响指标**：①患者总览、⑲科室分析/床位统计；患者关联与重复风险。

### P0-5 数据新鲜度、时间清洗与时间范围
- **事项**：明确上游同步 SLA（当前主表滞后 31~39 天，在院 `bedside` 无近 24h/7d 数据）；各上游表给出权威时间字段（生命体征 `time`、检验 `authTime/collectTime`、医嘱 `orderTime/planTime`、执行 `exeTime/checkTime`、报告 `examTime`、评分 `time` 等）；清洗/过滤未来时间与异常时间。
- **验收**：
  - 进入 Dashboard 的有效数据中不存在未来时间（当前源库 `bedside` 未来 966 条、`nurseRecords` 1 条均不得展示；`VI_ICU_EXAM.collectTime` 2000-01-09 异常有处理）；
  - 页面明确展示 `asOf`/数据更新时间/新鲜度告警；实时监护在 SLA 未达标前保持“不可用”而非假装实时；
  - 对 `bedside` 1,047 条 2026-11-18 后数据（含 6 名已出科患者的 2030 年 `param_in_day/out_day` 522×2 与 3 条 2026-12-18 排便记录）完成源头修复/丢弃规则。
- **影响指标**：③实时监护、⑰预警、⑱时间轴/回放；实时监护数据就绪 3/6 的新鲜度项。

### P0-6 SOFA 输入完整性与缺失处理
- **事项**：为 SOFA 六子项补齐同时刻输入：呼吸支持（`deviceBind(type=vent)`/通气医嘱/呼吸机参数，在院仅 53/124 有绑定，需权威来源）、升压药剂量及实际执行时序（当前只有 `ZYYZ` 医嘱名/剂量与 7 天 `score_records` 片段）、24h 尿量完整时间窗（当前 `param_niaoLiang` 117/124、小时桶/累计口径待确认）；确认 `GCS`/`PLT`/`TBIL`/`CREA`/`PF_RATIO` 返回完整性。
- **验收**：`lib/sofa.ts` 分项/完整性/下限展示规则在真实数据下可验证；缺失子项不计分、不显示完整评分、不默认正常/0；若上游提供权威 SOFA 评分接口，明确与本地计算的取舍（不并行冒充）。
- **影响指标**：⑤SOFA/qSOFA、⑯ICU-05 相关判定；临床计算第 3 项；真实端到端 SOFA 从 `BLOCKED` 转为可验证。

---

## 3. P1：补齐核心临床数据域与功能接口（按依赖顺序）

### P1-1 检验趋势、血气分析、检查报告（⑦⑧⑨）
- **事项**：基于 `VI_ICU_EXAM_ITEM_20261116`（2,417,367 行、6,210 人、乳酸 40,940、5,482 乳酸患者）、`VI_ICU_EXAM`（732,566）、`VI_ICU_REPORT`（173,381，conclusion 133,149）明确权威数据源与接口；扩 `MetricCode/PARAMETER_CODE_MAP` 与单位换算，至少覆盖乳酸、肌酐、胆红素、血小板、PaO2/FiO2，并视需要 WBC、PCT、HCT、pH、PCO2、PO2、K/Na；提供检查报告接口或放宽 `clinical` 契约。
- **关键约束**：`VI_ICU_EXAM_ITEM` 当前表仅 8 天切片（55,471 行/129 人），不得替代备份表全量；`bGATemp` 仅 `mrn` 关联、在院 57/124，不能冒充全量血气；`bGATemp` 到 `EXAM.reportID` 仅 5/5 样本对齐，不做全量结论。
- **验收**：
  - 真实接口返回检验/血气/报告并在 `/labs` 与报告入口展示；在院关键项覆盖可复算（乳酸 104/124、血小板 99/124、肌酐 98/124、胆红素 102/124、PaO2 87/124；报告 110/124）；
  - 检验趋势只展示真实返回的观测，缺失断线不补 0；报告 `conclusion` 缺失显示未知。
- **影响指标**：⑦⑧⑨；SmartCare 数据覆盖不计（核心仍在 DC）；DataCenter 覆盖维持 ✓；映射完成度提升。

### P1-2 评分数据接入：RASS/疼痛/Braden/GCS/APACHE II（④⑥）
- **事项**：确认 RASS、疼痛、Braden、GCS 由后端评估接口返回还是由 Dashboard 直连源（真实模式不直连，需接口）；扩观测编码/DTO；APACHE II 明确由后端统一计算还是本地计算（新增契约/页面/测试），源库 `score.apacheII` 11,852 条（6,085 人；在院 19/124）仅作参考历史数据，不直接当实时评分。
- **验收**：
  - `/patients/[id]`/`/organ` 真实展示各评分及缺失状态；GCS 在院 66/124 覆盖，缺失者显示未知并抑制相关计算；
  - APACHE II 有明确计算来源、口径版本、缺失处理与真实样例验证；
  - RASS/疼痛/Braden 不再“源库有、Dashboard 无接口”。
- **影响指标**：④⑥；临床计算新增 APACHE II 项（7/10 → 8/10 视验收）；映射完成度提升。

### P1-3 医嘱、用药执行、护理记录与提醒（⑪⑫）
- **事项**：与 Java/上游确定接口：医嘱（`VI_ICU_ZYYZ` 8,562,033 或权威医嘱接口）、执行（`HSZ_YYZXJL` 3,619,551 / `drugExe` 2,343,852）、护理记录（`nurseRecords` 919,337）、护理提醒（`nurse_reminders` 220,900）；定义 `Intervention` 契约字段映射（type/startTime/endTime/dose/doseUnit）；明确医嘱≠执行、计划时间≠执行时间、剂量单位与给药途径。
- **关键约束**：`HSZ_YYZXJL.exeTime` 缺失 698,236/3,619,551=19.29%，不得当执行时间；`drugExe` 状态 finished/invalid/ready/working/paused 需语义核对；`nurseRecords.templateName` null 875,811/919,337=95.27%；`nurse_reminders` 不能替代 Java 预警权威。
- **验收**：真实接口返回可区分“医嘱/执行/护理记录/提醒”；`/api/patients/[id]` 展示执行状态与缺失；干预契约只在有确认执行时间与剂量时计算结果；缺失显示未知，不默认 0。
- **影响指标**：⑪⑫；映射完成度提升；`docs/FEATURE_CHECKLIST` 中 not_implemented 域转为已实现并测试。

### P1-4 置管、导管、设备绑定与 CRRT 专有数据（⑬）
- **事项**：接入 `tubeExe`（76,428；在院 95/124）、`deviceBind`（5,031；在院 53/124）、`deviceOnline`（364）、`prone_session`（111）；明确高频 `deviceCap` 14,796,259 的消费场景；**要求上游提供 CRRT 治疗/剂量/时长/滤器/停机专有数据源或接口**（当前无专有集合；`PATOPER` CRRT 仅 5、气管插管 0、CVC 0、俯卧位 0，不能替代；`deviceBind(type=crrt)` 仅 1 条；`ZYYZ` crrt 17,945 只是医嘱名）。
- **验收**：
  - 置管/设备绑定/在线/俯卧位在真实页面可查，缺失（如 `unBindTime=null` 在院 70 条中 51 条）明确显示“未解绑/状态未知”；
  - CRRT 专有信息在获得正式数据源前保持未实现，不用医嘱/手术词条冒充；获得数据后按治疗记录验收；
  - 设备/置管不补造，真实模式缺失为空。
- **影响指标**：⑬；SmartCare 映射/计算；实时监护后续基础。

### P1-5 出入量与尿量时序聚合（⑩）
- **事项**：确认 `URINE_OUTPUT` 小时桶/单位口径与 `param_niaoLiang`（在院 117/124）；确认静脉入量/出量（`configParam` 静脉入量、`param_in_day/out_day` 等）来源与单位；实现尿量/出入量时序聚合、24h 尿量窗口、平衡计算；`patient-card io*` 24h 汇总若接入必须与小时桶分离。
- **验收**：
  - 24h 尿量/出入量在真实数据可复算，小时桶与汇总不混；单位换算（L/h、mL）有确认规则；
  - 缺失小时/汇总不全时标“数据不完整”，不当作 0 或正常；禁止把 `io*` 24h 汇总拆成小时序列；
  - 出入量时序聚合加入临床计算验收清单（临床计算 7/10 → 8/10 视验收）。
- **影响指标**：⑩；SOFA 肾项输入。

### P1-6 脓毒症/感染性休克结构化事件与脓毒症评估（⑭）
- **事项**：要求上游提供结构化脓毒症/感染性休克诊断、疑似感染事件、培养结果/药敏、抗生素配对、SOFA 基线等数据；扩 Java `sepsis-assessment` 或新增感染事件接口；`lib/sepsis.ts` 的 `infectionPaired`/`suspectedInfectionHour` 必须有真实来源；历史表 `diseaseDiagnosis` 517（在院 0）、`infectionShock` 97（截止 2024-09-08）、`DanBZYujing` 仅 6 天等仅作历史留存，不作现患率/实时识别；`ZYBR.ruYuanDiagnose` 661 文本仅线索。
- **验收**：
  - 真实 `sepsis-assessment` 或新接口返回筛查状态、qSOFA、规则版本、感染证据；明确“规则筛查≠诊断”，无 SOFA/无感染证据时显示“不可评估/数据不足”而非“未触发=排除”；
  - 感染事件/培养-抗生素配对真实样例可复算；脓毒症/休克识别不依赖陈旧文本表；
  - 临床计算规则 `lib/sepsis.ts` 真实端到端验证（未验证前不标完成）。
- **影响指标**：⑭、⑮（感染/Bundle 判定基础）、临床计算真实端到端。

### P1-7 ICU-05 患者级 Hour-1 Bundle（⑮）
- **事项**：接入 Java `GET /api/v1/patients/{id}/icu05-bundle` 真实返回（`status/statusLabel/ruleVersion/windows[].state/message`）；源库 `score_records` 542 条仅 2026-03-25~31、`compliant_1h=true` 0、完成分项全 0、无 `pending_review`，只能作历史样本，不能当完整患者级功能；若继续用源表需上游补齐患者级完成分项与 `pending_review` 单列。
- **验收**：
  - 患者级 Bundle 在 `/sepsis` 或患者工作台真实展示三态/窗口/规则版本；`pending_review` 单列；缺失/不可评估不显示 0%；不把超时状态 `pending` 当 `pending_review`；
  - 真实样例与规则版本可复算；只有 7 天且完成全 0 的源表不得给出完成率结论。
- **影响指标**：⑮；ICU-05 严格口径在患者级落地。

### P1-8 预警中心与风险规则（⑰）
- **事项**：以 Java `/api/v1/alerts` 为权威，完成真实列表/处置 `POST /api/v1/alerts/{id}/review`（DOCTOR 角色、`Idempotency-Key`、`expectedVersion`）联调；`alert_records`（8,268；在院 124/124）与 `nurse_reminders` 作为源数据/审计镜像时需明确字段映射与权威边界；`alert_outcomes` 当前 0；补 `ward-priority` 真实返回；`models/status` 模型未就绪时显示规则评估不可用/不可评估，不冒充模型。
- **验收**：预警中心真实展示/处置成功与版本冲突/无权限失败；`alert_records` 与 Java 预警实体的差异有文档；公示数据时间与规则版本；`model.prediction` 仍为 null 时界面明确“规则评估，非 ML 预测”。
- **影响指标**：⑰、⑳；实时监护中的实时告警推送（P2）。

### P1-9 时间轴/回放与真实历史住院（⑱）
- **事项**：上游支持指定历史 encounter；在真实观测（P0-3）基础上完善时间轴装配；真实模式回放覆盖当前可获取 72h 窗口并明确限制；完整回放继续标 `DEMO_ONLY`，不冒充真实。
- **验收**：`/timeline` 真实事件带来源/时间；`/replay` 真实模式给出可用窗口/缺失说明；历史住院不再仅“界面明示不支持”或在上游支持后可用。
- **影响指标**：⑱；`docs/FEATURE_CHECKLIST` “真实历史 stay 查询”解除。

---

## 4. P2：实时监护、AI/ML 与持续治理

### P2-1 真实实时监护（实时完成度 0/3 → 目标）
- **事项**：建设/接入真实 WebSocket/SSE 推送服务与事件契约；将 `bedside` 连续生命体征、`deviceCap` 高频参数、`deviceOnline`/`deviceBind` 设备状态映射到 Dashboard 事件；对接实时告警（Java 权威）；停止仅 Demo SSE；定义断线重连/去重/过期/背压/降级。
- **验收**：
  - 实时推送真实可用（非轮询伪装），事件带来源时间/质量标记；`/api/realtime/stream` 真实模式不再 503 `realtime_not_configured`；
  - 高频/波形参数有明确 `MetricCode`/契约与单位/采样率映射，不把未验证的 `deviceCap.code` 直接当临床指标；
  - 实时告警推送与预警处置闭环可验证；实时发送延迟/掉线/重连有监控；
  - 实时数据就绪检查中“高频参数映射”“新鲜度”转为就绪；新鲜度 SLA 达标。
- **影响指标**：实时监护 0/3；数据就绪 3/6 → 6/6（取决于源/服务）。

### P2-2 真实 AI Agent / RAG / 预警解释 / SBAR 草稿 / 多 Agent
- **事项**：配置真实 `AGENT_API_BASE_URL`，按能力逐项实施并验收：
  1. 患者问答 `/api/agent`（已有路由/Provider 抽象，完成真实调用、权限、审计、超时/失败降级）；
  2. RAG 知识库问答与引用校验（检索片段带来源引用，无引用不下结论）；
  3. 预警/病情解释生成（只引用真实数据与规则证据，不替代预警权威）；
  4. SBAR/病程草稿生成与人工审核/回写（草稿态、医师确认、不自动医嘱）；
  5. 多 Agent 编排/工具调用与审计（记录模型/版本/提示版本/输入哈希/输出/人工状态）。
- **验收**：
  - 每项能力真实调用有样例、引用来源、失败/超时/不可用显式提示；权限按调用者与患者范围；输出脱敏；人工审核留痕；
  - 不把本地规则摘要/SBAR 规则草稿计为 AI 完成；界面明确区分“规则生成”与“LLM 生成”；
  - AI 功能完成度逐项从 1/6 更新；未实现能力继续标 `NOT_IMPLEMENTED`/`BLOCKED`。
- **影响指标**：AI 功能完成度；红线：不自动医嘱/不自动决策、无引用不下结论、不伪造来源。

### P2-3 真实 ML 风险预测（仅在验证后上线）
- **事项**：按 `docs/AI_ML_AGENT_ARCHITECTURE.md` 路线：先积累标注（脓毒症/休克确诊、预警复核结果弱标注），做离线逻辑回归/XGBoost 候选；时间切分、校准/亚组公平性、特征版本、缺失标记；影子运行 → 灰度 → 上线；漂移监控与超阈降级回规则。当前 `score_records` 仅 7 天/298 人且模型字段仅 293 条 `temporal_risk_scanner`，不足以上线；不得用规则/LLM 分数冒充模型概率。
- **验收**：模型注册表（版本/特征/训练窗/指标/校准）完整；影子运行期与规则并行对比；界面区分规则评估与 ML 预测，模型不可用明确降级；7 个风险任务逐一给出可用/不可评估状态与阈值校验。
- **影响指标**：⑳AI/模型预测、临床计算第 10 项（真实 ML/风险预测）。

### P2-4 数据治理、字典、隐私与审计
- **事项**：
  - 清洗/防再生：未来时间（`bedside` 966 条、`nurseRecords` 1 条）、异常 2000 年 `collectTime`、重复 `ZYBR`（2 组 4 行）、`EXAM_ITEM` 8 天切片与备份表混用风险、`bedside` 1,047 条 2026-11-18 后脏数据；
  - 字典：`department` 占位脏行、`patient.status` 拼写、`KSXX`/`YLZ` 科室/医疗组编码映射；
  - 隐私：真实 DTO/日志/缓存/导出/PII 字段（`idCard/身份证号/tel/address/contacts*` 等）去标识化验收；沿用 `REAL_DATA_MAPPING` 不映射/不展示；审计访问日志；
  - 质量监控：复用 `/api/data-quality` 检查（完整性/核心指标覆盖/时效/异常值/重复/关联/映射剔除与降级），真实模式 `no_data/degraded/ok` 语义正确，不造数、不显示“无异常”当健康。
- **验收**：源库/契约层均有清洗计数与告警；数据质量页真实展示降级/剔除计数；隐私渗透测试通过；无 PII 出现在 API/日志/页面/导出。

### P2-5 测试、契约验证与运维
- **事项**：在隔离环境运行 `npm test`（当前 20 个测试文件未运行）；新增/加强针对 ICU-05 严格分母/0 分母/分项不全/占位/未来时间/重复/PII 的测试；真实接口契约回放（record/replay 脱敏样本）；性能/恢复/索引/备份验证；真实环境监控与值班响应。
- **验收**：记录测试通过数与真实契约回放结果；关键红线用例（0 分母/分项不全/pending 单列/缺失不当 0/规则不包装成预测/隐私字段不外泄）全部有自动化断言；上线前安全/隐私/合规评审通过。

---

## 5. 逐功能验收映射（20 项）

| # | 功能 | 当前主要 blocker | 对应工作项 | 验收口径要点 |
|---:|---|---|---|---|
| ① | 患者总览 | 真实后端/在院口径 | P0-1、P0-4 | 真实在院截面与床位/告警来源可复算 |
| ② | 患者详情 | 真实后端/历史 stay | P0-1、P1-9 | `patient-card` 真实字段；缺失显示未知 |
| ③ | 生命体征时序 | `sepsis_clinical_observation` 缺失、数据滞后 | P0-3、P0-5、P2-1 | 真实 `clinical-data` 15 指标；未来/异常剔除计数 |
| ④ | GCS/RASS/疼痛/Braden | 无 RASS/疼痛/Braden 编码/接口；GCS 仅 66/124 | P1-2 | 评分来源与缺失状态；缺失不默认 15/正常 |
| ⑤ | SOFA/qSOFA | 后端无 SOFA、子项输入缺 | P0-6、P1-8 | 子项完整/partial/缺失区分；后端 `sofa=null` 或扩接口 |
| ⑥ | APACHE II | 无计算/接口 | P1-2 | 明确计算归属、版本与样例 |
| ⑦ | 检验趋势 | 无检验接口/映射；观测源缺失 | P0-3、P1-1 | 真实检验编码、单位、趋势；缺失断线 |
| ⑧ | 检查报告 | 无接口/映射 | P1-1 | 报告/结论真实返回；缺失未知 |
| ⑨ | 血气分析 | 完整项目未映射；bGATemp 仅 mrn | P1-1 | 血气项目来源与编码确认；不以 5 样本推全量 |
| ⑩ | 出入量/尿量 | 仅 `URINE_OUTPUT` 映射；无聚合 | P1-5 | 小时桶/24h 窗口/平衡；不拆 24h 汇总 |
| ⑪ | 医嘱与用药执行 | 无接口/映射；医嘱≠执行 | P1-3 | 执行时间/状态/剂量语义确认；exeTime 缺失处理 |
| ⑫ | 护理记录/提醒 | 无接口；提醒不替代权威预警 | P1-3、P1-8 | 真实护理记录/提醒；缺失与混淆防护 |
| ⑬ | 置管/导管/设备/CRRT | 无接口；CRRT 专有缺失 | P1-4 | 置管/设备真实；CRRT 独立数据源，不用 PATOPER 替代 |
| ⑭ | 脓毒症/感染性休克识别 | 结构化事件缺失、源陈旧 | P1-6 | 感染事件/培养/抗生素配对来源；筛查≠诊断 |
| ⑮ | ICU-05 患者级 Bundle | 仅 7 天、完成全 0、无 pending_review | P1-7 | 上游 Bundle 真实返回；pending_review 单列；不显示 0% 当完成 |
| ⑯ | ICU-05 质控统计 | 严格口径/源表质量 | P0-2 | 9 透传字段/ruleVersion/时间范围；0 分母/分项不全抑制 |
| ⑰ | 风险预警/预警中心 | Java 权威接口未联调；模型无预测 | P0-1、P1-8、P2-3 | 预警列表/处置真实；规则与模型分离 |
| ⑱ | 时间轴/回放 | 无专用接口；观测缺失；历史 stay | P0-3、P1-9 | 真实事件时间轴；回放窗口限制说明；Demo 明确 |
| ⑲ | 科室分析/床位统计 | 真实接口/字典/床位状态 | P0-4、P1-8 | 患者截面占用可复算；流量无接口保 null；科室映射确认 |
| ⑳ | AI 辅助与模型预测 | Provider 未配置；RAG/ML 未实现 | P2-2、P2-3 | 6 项 AI 能力逐项真实验收；规则/LLM/ML 不混 |

---

## 6. 验收口径与更新规则（每阶段结束必须执行）

1. **重新审计/实测**：每个阶段结束后以只读聚合/真实接口回放重新统计九维度，**保持分维度独立**，不合并成单一百分比；每项给分子/分母/方法/时间范围/规则版本。
2. **状态标记**：源库事实 `REAL_CONFIRMED`；契约/代码 `API_CONFIRMED`；仅结构 `SCHEMA_CONFIRMED`；仅演示 `DEMO_ONLY`；未实现 `NOT_IMPLEMENTED`；未联调/无法验证 `BLOCKED`。不得把 `API_CONFIRMED` 写成真实完成。
3. **数据正确性红线**：
   - 分母 0/null 不显示 0%；分项不完整不计算完成率并说明缺字段；
   - `pending_review` 不进正式分母、单列；欠测/不可评估/缺失独立统计；
   - 缺失不默认 0/正常/阴性；未来/异常时间剔除并计数；
   - 保留规则版本、统计时间范围、`asOf`、来源。
4. **隐私红线**：任何真实数据样例/报告/日志不得含姓名、住院号、证件号、电话、地址、医生姓名等；抽样用计数/哈希。
5. **变更管理**：真实模式相关配置（`DATA_MODE`、`CLINICAL_API_*`、`QUALITY_API_BASE_URL`、`AGENT_API_BASE_URL`、`HOST_AUTH_*`）由环境配置管理，不在仓库/报告写真实密钥；上线前完成安全/隐私评审。
6. **测试留痕**：运行 `npm test` 并把通过/失败用例写入验收记录；未运行不得标通过。

## 7. 风险登记与应对

| 风险 | 概率/影响 | 应对 |
|---|---|---|
| quality 上游无法返回严格分母 9 字段/`ruleVersion` | 高/高 | 作为 P0 门禁；未满足前 ICU-05 仅展示“不可评估/数据不足”，不展示正式完成率；推动上游重建/补字段 |
| `sepsis_clinical_observation` 实际在未授权库/不存在 | 高/高 | 只申请合规联调环境或修订上游接口；不扫描其他库；未确认前真实观测保持空白/不可用 |
| 源库同步持续滞后（31~39 天） | 高/高 | SLA 与同步监控；界面强制显示数据时间；实时功能不以库内最新冒充当前 |
| 在院口径不一致导致人数/占用率争议 | 中/中 | P0-4 书面确认权威源；展示口径与差异说明；不使用两库混合计算 |
| 脓毒症/感染性休克/CRRT 结构化数据缺失 | 高/高 | 明确数据拥有方与接口；缺失时对应功能标未实现/不可评估；不用文本/医嘱词条替代 |
| 源表质量缺陷（8 行 0%、57 行脏 dept、重复、未来时间） | 高/中 | 契约层强校验/抑制 + 源头修复双轨；清洗计数与监控；回归用例 |
| AI/ML 过度宣称或输出被当诊断 | 中/高 | 规则/LLM/ML 明确分离与标识；无引用不下结论；人工审核；模型验证后才上线 |
| PII 泄漏 | 低/高 | 最小映射、脱敏/去标识、日志/缓存/导出审计；真实 DTO 不返回多余 PII |
| 测试/真实联调不足导致回归 | 中/高 | 每阶段真实契约回放 + 自动化红线用例；上线前完整 `npm test` 与隔离环境验收 |

## 8. 不做清单（明确排除）

- 不修改本轮只读审计所依据的数据库/配置/业务代码（修改属于后续实施阶段，且须走变更管理）。
- 不用 `PATOPER` 替代 CRRT 治疗记录；不把 `ZYYZ` 医嘱关键词当执行；不把 `patient-card` 的 24h `io*` 汇总拆造成小时时序；不把 `param_TiWei`（体位）当体温；不把 `nurse_reminders` 替代 Java 权威预警；不把 `score_records` 7 天切片或规则结果包装为 ML 预测。
- 不扫描未授权的 MySQL/PostgreSQL/其他库；不把真实数据上传外部/仓库；报告不输出原始 PII 样本。
- 不把页面/API 结构存在或未运行的测试文件计为真实完成/测试通过。

## 9. 证据与关联文件

- 同批报告：`DATABASE_AUDIT_REPORT.md`、`DATABASE_FIELD_MAPPING.md`、`FEATURE_DATA_COVERAGE.md`、`DATA_RECONCILIATION_REPORT.md`、`MISSING_FEATURES.md`
- 既有约束：`docs/REAL_DATA_MAPPING.md`、`docs/FEATURE_CHECKLIST.md`、`docs/JAVA_API.md`、`docs/AI_ML_AGENT_ARCHITECTURE.md`、`docs/CLINICAL_RULES.md`、`docs/CLINICAL_RULES_UNIFICATION.md`、`docs/SSR_DATA_SECURITY.md`、`docs/HOST_AUTH_MATRIX.md`
- 代码：`lib/adapters/`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/department-stats.ts`、`lib/workspace-data.ts`、`lib/realtime.ts`、`lib/ai-provider.ts`、`lib/risk-view.ts`、`lib/integration-status.ts`、`app/api/**/route.ts`、`app/**/page.tsx`
- 临时聚合证据（禁止外传 PII 样本）：`C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`（`db-overview.json`、`sc-metrics*.json`、`dc-metrics.json`、`reconcile.json`、`extra.json`、`more.out`、`q9.js`~`q16.js`）
