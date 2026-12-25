# ICU Clinical Dashboard 数据库字段映射报告

- 生成日期：2026-12-25（UTC）
- 依据：只读审计 `SmartCare`（259 集合）与 `DataCenter`（23 集合）实际字段/聚合结果，以及 `D:\icu-clinical-dashboard` 只读代码（`lib/adapters/`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/sofa.ts`、`lib/types.ts` 等）
- 脱敏声明：本报告只列字段名、聚合计数、编码与通用临床项目名；**不含**真实患者姓名、住院号、身份证号、手机号、地址、床位责任人姓名等 PII 值；所有样本值均不摘录。
- 本报告不修改任何数据库/配置/业务代码。

## 0. 状态标记与映射层级

| 标记 | 含义 | 本报告中的使用边界 |
|---|---|---|
| `REAL_CONFIRMED` | 数据库中存在真实记录，字段结构/计数/时间范围已由只读查询确认 | 只证明“源库有数据”，不证明 Dashboard 已接入 |
| `API_CONFIRMED` | 真实适配器/接口契约中存在字段映射，并有代码/契约测试证据 | 只证明“代码契约已写”，不代表真实 HTTP 联调成功 |
| `SCHEMA_CONFIRMED` | 仅字段结构/集合结构存在（空表、字典表、配置表、元数据） | 不能当作业务覆盖 |
| `DEMO_ONLY` | 仅演示种子/派生数据可见，真实模式不造数 | 不能作为临床真实数据结论 |
| `NOT_IMPLEMENTED` | 代码明确未实现/未接入 | 对应功能不可宣称完成 |
| `BLOCKED` | 依赖环境/上游未配置或无法验证，无法完成真实端到端核对 | 需在联调阶段解除 |

### 映射方向说明（重要）

1. **Dashboard 真实模式不直连 `SmartCare` / `DataCenter`**：`lib/adapters/index.ts` 的 `HttpClinicalAdapter` 只通过 HTTP 访问上游（`CLINICAL_API_KIND=sepsis-java | patient-card | clinical`）。
2. 因此字段映射分三层：
   - **层 A（源库 → 上游规则/API）**：源库字段由 Java 脓毒症后端、patient_card 或 quality 后端读取并产出 API DTO；部分对应关系在源库结构/名称上可证，部分只能待确认。
   - **层 B（上游 API → Dashboard 内部契约）**：`lib/adapters/mapping.ts` 已实现，可给出确定字段映射，有契约 fixture 测试；本次未做真实 HTTP 联调（`BLOCKED`）。
   - **层 C（源库 → Dashboard）**：真实模式无直连，**本报告不把任何源库字段写成 Dashboard 已直接使用**；只有在联调/后端路由确认后才算打通。
3. 源库数据以 **聚合计数** 标注实测覆盖；不用集合名/集合存在替代字段语义判定。

### 本报告核验的映射总览

| 指标 | 分子/分母 | 比例 | 口径 |
|---|---:|---:|---|
| 20 项功能字段映射覆盖 | 10/20 | 50.00% | 20 项功能中，至少一个核心数据面存在真实适配器/接口字段映射的功能数（F01/F02/F03/F05/F07/F10/F14/F15/F16/F17） |
| 观测指标参数级映射 | 15/15 | 100.00% | Dashboard `MetricCode` 15 种均出现在 `PARAMETER_CODE_MAP`（21 个上游参数别名 → 15 种指标） |
| ICU-05 质量新透传字段契约 | 9/9 字段契约 | 契约完整；真实返回 0/9 已证实 | `strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`；`lib/quality-adapter.ts` 兼容解析，但 `QUALITY_API_BASE_URL` 未配置/未联调，`BLOCKED` |
| 患者主索引跨库关联 | 24,437/25,263 | 96.73% | DataCenter `VI_ICU_ZYBR` 去重 `pid` 匹配 SmartCare `patient.hisPid`；反向 24,437/24,437=100% |
| 源库→Dashboard 直连 | 0 | — | 代码无直连；`patient-card` 上游模型标注读取 SmartCare `patient`，但真实服务未联通 |

---

## 1. 标识体系与患者主索引

### 1.1 标识关联键

| 来源 | 字段 | 格式/实测 | 对应关系 | 状态 |
|---|---|---|---|---|
| SmartCare `patient` | `_id` | 24 位 hex；29,467/29,467 唯一 | SmartCare 内部患者主键；`bedside/score/drugExe/nurseRecords/tubeExe/deviceBind` 等 `pid` 指向它 | `REAL_CONFIRMED` |
| SmartCare `patient` | `hisPid` | 纯数字 29,467/29,467；去重 24,437 | HIS 患者标识；映射到 DataCenter `VI_ICU_ZYBR.pid`、`VI_ICU_ZYYZ.pid`、`VI_ICU_EXAM.hisPid`、`VI_ICU_REPORT.pid`、`VI_ICU_PATOPER.pid`、`VI_ICU_HSZ_YYZXJL.pid`、`VI_ICU_EXAM_ITEM.hisPid` | `REAL_CONFIRMED`（配对抽样 5,000/5,000 一致） |
| SmartCare `patient` | `mrn` | 纯数字 29,467/29,467；去重 24,437 | 映射到 DataCenter 各表 `mrn`；`sameMrnMultiHisPid=0` | `REAL_CONFIRMED` |
| SmartCare `patient` | `hisPid` vs `mrn` | 同一 `hisPid` 多 `mrn` = 0；`hisPid`/`mrn` 一对一 | 两键在 SmartCare 内等价 | `REAL_CONFIRMED` |
| SmartCare `bGATemp` | `mrn`（无顶层 `pid`） | 6,867 个不同 `mrn`，6,856 匹配 `patient.mrn`（99.84%） | 需经 `mrn` 关联患者；`eventExe` 内有执行明细 | `REAL_CONFIRMED` |
| DataCenter `VI_ICU_ZYBR` | `pid` / `mrn` | `pid` 去重 25,263、`mrn` 去重 25,263；2 组 `mrn` 完全重复 4 行 | `pid = patient.hisPid`、`mrn = patient.mrn` | `REAL_CONFIRMED` |
| DataCenter `VI_ICU_EXAM` / `EXAM_ITEM*` | `hisPid` | `EXAM` 21,396 个 `hisPid` 全部匹配 SmartCare；`EXAM_ITEM` 129/129 | 与 SmartCare `hisPid` 同义 | `REAL_CONFIRMED` |
| DataCenter `VI_ICU_REPORT/PATOPER/ZYYZ/HSZ_YYZXJL` | `pid` | 匹配率 92.97%~97.48%（去重 `pid`） | 与 SmartCare `hisPid` 同义 | `REAL_CONFIRMED` |
| Dashboard `lib/identity.ts` | `internalPatientId(externalPatientId)` / `internalStayId(externalPatientId, externalStayId)` | 外部 `id/encounterId` 派生内部 id；冲突显式报错 | 真实 API 的 `id`/`encounterId` 映射到内部患者/stay；不直接使用数据库 `_id`/`hisPid` | `API_CONFIRMED` |

### 1.2 使用注意事项

- **一对多住院**：SmartCare `patient` 同 `hisPid` 多文档 3,779 组（8,809 条；多 `icuAdmissionTime` 3,362 组；同 `icuAdmissionTime` 417 组；其中 17 组同时含 `status=admitted` 与历史文档）。跨库 JOIN 只能先按 `status=admitted` 筛选或按住院期/stay 限定，否则会把历史档案/历史住院拼成当前患者。当前在院 124 人的 `hisPid` 在 `patient` 中唯一（124/124）。
- **DataCenter 重复**：`VI_ICU_ZYBR` 有 2 组 `mrn` 各 2 行（4 行完全重复，均为出科），聚合前需去重。
- **在院状态差异**：SmartCare `patient.status=admitted` 124 vs DataCenter `VI_ICU_ZYBR.zyzt=在科` 127；差异 3 人（2964 2 人、3409 1 人；SmartCare 侧分别 1 人 `invalid`、2 人 `wait_admitted`），科室不一致 0。详见 `DATA_RECONCILIATION_REPORT.md`。
- **时间不能互换**：`patient.admissionTime`（入院时间，2020-10-14~2026-11-16）与 `patient.icuAdmissionTime`（ICU 入科时间，2020-10-26~2026-11-16）含义不同；现有样本存在两者跨小时/跨天差异。

---

## 2. 患者主档映射（`patient` / `VI_ICU_ZYBR`）

### 2.1 Dashboard 内部字段与真实适配器

真实适配器来源：
- `sepsis-java`：`GET /api/v1/patients?page&size`（DTO `id/patientId/encounterId/label/bed/department/admittedAt/version/createdAt`；无年龄/性别/诊断/住院号/责任医生）。
- `patient-card`：`GET /api/patients/dashboard/{deptCode}`（卡片字段较全）。
- `clinical`：`GET /api/clinical/dataset?deptCode=`（Dashboard 自定义契约，上游无实现，`BLOCKED`）。

| SmartCare 字段（实测） | DataCenter 对应（实测） | Dashboard 字段/契约 | 适配器映射 | 状态 |
|---|---|---|---|---|
| `_id` 24hex 29,467 | —（DC 用 `pid`，不等同 `_id`） | —（不直接对外暴露） | 真实 API 以外部 `id` 重新派生 `internalPatientId` | `REAL_CONFIRMED`（源） |
| `hisPid` 数字 29,467；去重 24,437 | `VI_ICU_ZYBR.pid` 去重 25,263，匹配 24,437 | 外部 API `id`（由后端生成） | 并非 Dashboard 直接映射；主键转换在上游/identity 层 | `REAL_CONFIRMED`（源） |
| `mrn` 29,467 | `VI_ICU_ZYBR.mrn`、`ZYYZ.mrn`、`EXAM_ITEM` 无独立 mrn | `Patient.mrn` | `patient-card` → `mrn`；`sepsis-java` 不返回 | `API_CONFIRMED`（card） |
| `name` 29,467 | `VI_ICU_ZYBR.name` | `Patient.name` | `sepsis-java` `label`/`name`；`patient-card` `name` | `API_CONFIRMED` |
| `gender` 29,467 | `VI_ICU_ZYBR.gender` | `Patient.sex` | `sexOf(gender ?? sex)`；缺失 → `未知`，不默认男女 | `API_CONFIRMED` |
| `birthday`（Date）29,463（`birthday` 全量 29,467） | `VI_ICU_ZYBR.dob`/`age` | `Patient.age` | `ageOf()`：优先 `age`，再 `birthday`；缺失 → `null`（禁止 0 岁） | `API_CONFIRMED` |
| `admissionTime` 29,467；2020-10-14~2026-11-16 | `VI_ICU_ZYBR.inPatientTime` 2020-10-14~2026-11-16 | `StayShell.admitTime` | `sepsis-java` `admittedAt`；`patient-card` 先 `icuAdmissionTime` 再 `admissionTime` | `API_CONFIRMED` |
| `icuAdmissionTime` 29,467；2020-10-26~2026-11-16 | `VI_ICU_ZYBR.admitTime` 2020-10-26~2026-11-16 | `StayShell.admitTime` | 同上；与 `admissionTime` 不互换 | `API_CONFIRMED` |
| `icuDischargeTime` 25,425；`dischargeTime` 822 | `VI_ICU_ZYBR.dischargeTime`（空 107 行） | `StayShell.dischargeTime` | `validTime(dischargeTime) ?? validTime(icuDischargeTime)`（card）；`sepsis-java` `dischargedAt` | `API_CONFIRMED` |
| `deptCode`（在院 124 个覆盖 11 科室）；`hisBed`（124/124） | `VI_ICU_ZYBR.deptCode`/`bed`（在科 127/127 有值） | stay `bed`；`department` 页面按 deptCode 范围 | `sepsis-java` `bed`；`patient-card` `hisBed ?? bed`；`deptCode` 由路径/宿主范围决定，非患者可改参数 | `API_CONFIRMED` |
| `admissionDiagnosis` 29,286；`clinicalDiagnosis` 29,286（在院 123/124） | `VI_ICU_ZYBR.ruYuanDiagnose`/`diagnose`（文本） | `Patient.diagnosis` | `patient-card` `clinicalDiagnosis/admissionDiagnosis`；`sepsis-java` DTO 不返回 | `API_CONFIRMED`（card） |
| `medicalGroup` 6,229（在院 124/124） | `VI_ICU_YLZ` 医疗组字典（262 行；`deptCode` 与 SmartCare 11 科室码匹配 0/262） | `Patient.medicalGroup` | `patient-card` `medicalGroup`；缺失=null 不默认分组 | `API_CONFIRMED`；跨库字典体系待确认 |
| `bedDoctor` 29,238（在院 124/124） | `VI_ICU_ZYBR.doctor`/`doctorID` | `Patient.bedDoctor` | `patient-card` `bedDoctor`；不展示电话字段 | `API_CONFIRMED` |
| `admissionType`（复合值如“入院”“手术”“转入”“外院”及组合） | `VI_ICU_ZYBR.admissionSource` | `CardTag`（新/术/转） | `patient-card` 布尔 `newAdmission/surgeryAdmission/transferIn`；复合类型→三布尔值的上游规则待确认 | `BLOCKED`（转换逻辑未证实） |
| `status`（discharged 24,232 / invalid 5,085 / admitted 124 / wait_discharged 21 / wait_admitted 3 / invaild 1 / valid 1） | `VI_ICU_ZYBR.zyzt`（出科 25,138 / 在科 127） | 在科范围过滤（`scopeGuard`/`readGuard`） | Dashboard 以真实后端返回的患者列表为准；不直接读 `status` | `REAL_CONFIRMED`（源） |
| `vteRisk/pipeRisk/pressureDamageRisk/nutritionRisk`（patient-card 模型字段，源表未在 `patient` 中直接出现） | 未见结构化对应；存在 `score.pipeRiskMonitorScore` 等零散评分（App 侧） | `CardTag`（VTE/管/疮/养） | `patient-card` 映射 `level` → `high/medium/low/unknown` | `BLOCKED`（源字段/口径待确认） |
| `ioInMl/ioOutMl/urineMl/ioBalanceMl/ioWindowStart/ioWindowEnd`（patient-card） | 无直接 DC 字段；候选 `bedside` 小时出入量 + 配置 | 暂未映射到 Dashboard 时序 | `workspace-data.ts` 真实模式不造数；出入量未接入 | `NOT_IMPLEMENTED` / `BLOCKED` |
| `ventilator/crrt/difficultAirway`（patient-card） | 无 DC 对应；候选 `deviceBind(type=vent/crrt/monitor)`、`tubeExe` | 暂未使用 | 真实模式设备/CRRT 扩展数据明确未接入 | `NOT_IMPLEMENTED` |
| `nursingLevel/responsibleNurse`（patient-card 模型字段） | `patient.nursingLevel`、`patient.responsibleNurse` 字段存在 | 未映射 | 待确认展示口径 | `BLOCKED` |
| `idCard` 29,415、`tel` 27,761、`address`、`homePhone`、`contacts*`、`idType` 等 | `VI_ICU_ZYBR.idcardno`、`tel`、`contactsPhone`、`address`、`contactsName` 等 | **不映射、不展示** | 隐私字段，按 `REAL_DATA_MAPPING.md` 禁止进入 Dashboard | 不纳入映射完成度 |

### 2.2 映射结论（患者主档）

- **源库证据**：`patient` 字段结构完整，主档核心字段（姓名/性别/生日/入出院/ICU 时间/床号/科室/诊断/医生/医疗组/入院类型）真实覆盖高；在院 124 人 11 项字段覆盖率 123~124/124。
- **真实适配器证据**：`sepsis-java` 与 `patient-card` 各有已实现映射；`patient-card` 提供较全主档字段 + 卡片标签；`sepsis-java` DTO 主档字段不全（年龄/性别/诊断/住院号/责任医生缺失 → 显示未知，不编造）。
- **阻塞**：`patient-card` 的 `vteRisk/.../ventilator/crrt/difficultAirway/io*` 的真实上游计算源与语义未确认；`patient.status` 与 `VI_ICU_ZYBR.zyzt` 差异 3 人需联调确认权威口径。

---

## 3. 观测参数映射（生命体征 / 检验 / 血气）

### 3.1 Dashboard 真实观测契约

真实模式观测唯一来源：`sepsis-java` `GET /api/v1/patients/{id}/clinical-data?hours=72`，DTO 字段：
`parameterCode / value / unit / eventTime / ingestTime / reportedAt / sampledAt / sourceSystem / sourceRecordId / sourceParameterCode / measurementChannel / qualityStatus / clinicalUse / encounterLinkStatus / rawNumericValue / reportedNumericText / unitBasis / displayPrecision / sourceResultStatus / qualityNote / timeBasis / ingestTimeBasis / text / simulated`。

关键处理（`lib/adapters/mapping.ts`，`API_CONFIRMED`，契约测试存在；真实联调 `BLOCKED`）：
- 未知 `parameterCode` → 剔除并计 `droppedUnknownCode`，不猜。
- 缺失/非法时间、1970 占位 → 剔除；晚于 `asOf+5min` → 未来时间剔除。
- `qualityStatus=invalid` → 作废剔除；`unverified`/未知 → 待确认不参与评分。
- `clinicalUse=context_only` → 仅上下文不参与评分（`suspect`）。
- `encounterLinkStatus=unconfirmed` → 归属不确定，不参与评分（`suspect`）。
- 单位换算集中 `convertUnit()`；未知单位剔除并计 `droppedUnknownUnit`，不猜。
- 生理合理范围（`PLAUSIBLE`）外剔除并计 `droppedInvalidValue`。
- 同 stay + 指标 + 时刻去重计 `duplicateObservations`；数值/单位冲突计 `conflictingDuplicates`；>360min 入库延迟计 `delayedObservations`。
- 原始值/单位/时间与来源保留：`rawValue/rawUnit/rawTime/sourceSystem/sourceRecordId`。

**关键阻塞（层 A）**：该接口依据 `docs/REAL_DATA_MAPPING.md` 读取 Java 集合 `sepsis_clinical_observation`；但该集合在 SmartCare（259 集合）和 DataCenter（23 集合）中**均不存在**。因此 Dashboard 真实模式观测契约虽 `API_CONFIRMED`，但**上游数据落库位置/产出链路无法从本审计范围证实（`BLOCKED`）**。以下源库参数是“候选观测来源”，尚未看到后端把它们转成 `clinical-data.parameterCode` 的实现/接口。

### 3.2 15 种指标参数级映射（Dashboard 契约层）

| # | `MetricCode` | 标签/标准单位（`METRICS`） | `PARAMETER_CODE_MAP` 上游编码 | 契约状态 |
|---:|---|---|---|---|
| 1 | `hr` | 心率 bpm | `HR` | `API_CONFIRMED` |
| 2 | `sbp` | 收缩压 mmHg | `SBP`、`SBP_IBP`、`SBP_NIBP` | `API_CONFIRMED` |
| 3 | `dbp` | 舒张压 mmHg | `DBP`、`DBP_IBP`、`DBP_NIBP` | `API_CONFIRMED` |
| 4 | `map` | MAP mmHg | `MAP`、`MAP_IBP`、`MAP_NIBP` | `API_CONFIRMED` |
| 5 | `rr` | 呼吸 /min | `RR` | `API_CONFIRMED` |
| 6 | `spo2` | SpO₂ % | `SPO2` | `API_CONFIRMED` |
| 7 | `temp` | 体温 ℃ | `TEMP` | `API_CONFIRMED` |
| 8 | `gcs` | GCS 分 | `GCS` | `API_CONFIRMED` |
| 9 | `lactate` | 乳酸 mmol/L | `LACTATE` | `API_CONFIRMED`（上游实际是否返回 `BLOCKED`） |
| 10 | `creatinine` | 肌酐 mg/dL | `CREA` | `API_CONFIRMED`（同上） |
| 11 | `bilirubin` | 胆红素 mg/dL | `TBIL` | `API_CONFIRMED`（同上） |
| 12 | `platelets` | 血小板 ×10⁹/L | `PLT` | `API_CONFIRMED`（同上） |
| 13 | `pfRatio` | PaO₂/FiO₂ mmHg | `PF_RATIO` | `API_CONFIRMED`（同上） |
| 14 | `urine` | 尿量 mL/h | `URINE_OUTPUT` | `API_CONFIRMED`（同上） |
| 15 | `fio2` | FiO₂ % | `FIO2` | `API_CONFIRMED`（上游实际是否返回 `BLOCKED`） |

- 统计算法：`PARAMETER_CODE_MAP` 映射 21 个上游编码 → 15 种 canonical `MetricCode`；指标级完成度 15/15=100%。DASHBOARD 对 `VASOPRESSOR_ACTIVE`、`DIAGNOSIS`、`WEIGHT` 等编码**未映射**（按未知编码剔除/不消费）。
- 已证实上游产生（`REAL_DATA_MAPPING.md` 引用 Java 代码）：HR/SBP/DBP/MAP/RR/SPO2/TEMP/GCS/LACTATE；`CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/FIO2` 编码见上游判定代码，`clinical-data` 是否实际返回**待确认**。
- 单位换算覆盖：见 `mapping.ts` `convertUnit`（肌酐/胆红素/乳酸/体温/血压 kPa/血糖? 无、FiO2/SpO2 分数、尿量 L/h 与 ml/24h、血小板、GCS、PaO2/FiO2）；未知单位不猜。

### 3.3 SmartCare `bedside` 候选源参数（未直连、未映射到 Dashboard）

`bedside` 总量 62,544,156；在院 124 人 124/124 有记录（窗口内平均 3,034.5 条/人，最少 74、最多 12,154；平均 59.03 个 code/人；每人平均 54.3 个 code）。以下为在院 124 人窗口内关键 `code` 覆盖与记录数（由只读聚合得到）：

| SmartCare `bedside.code` | 候选含义（`configParam` 名称/结构） | 在院覆盖（患者数/124） | 记录数 | 候选映射到 Dashboard 指标 | 语义/单位确认 |
|---|---|---:|---:|---|---|
| `param_HR` | 心率 | 124 | 34,280 | `hr` | `REAL_CONFIRMED`（源）；到 `clinical-data` 映射未实现 |
| `param_spo2` | 血氧饱和度 % | 124 | 34,237 | `spo2` | 同上 |
| `param_resp` | 呼吸 | 124 | 34,260 | `rr` | 同上 |
| `param_nibp_s` | NIBP(S) mmHg | 124 | 32,579 | `sbp`（NIBP 通道） | 同上 |
| `param_nibp_d` | NIBP(D) mmHg | 124 | 32,580 | `dbp`（NIBP 通道） | 同上 |
| `param_nibp_m` | NIBP(M) mmHg | 110 | 32,189 | `map`（NIBP 通道） | 同上 |
| `param_ibp_s` | 有创收缩压 mmHg | 46 | 10,956 | `sbp`（IBP 通道） | 同上 |
| `param_ibp_d` | 有创舒张压 mmHg | 46 | 10,961 | `dbp`（IBP 通道） | 同上 |
| `param_ibp_m` | 有创平均压 mmHg | 47 | 10,953 | `map`（IBP 通道） | 同上 |
| `param_T` | 体温 ℃ | 124 | 13,380 | `temp` | 同上 |
| `param_TiWei` | 体位（`configParam`：体位，非体温） | 115 | 16,483 | 不映射到 `temp` | **不得误映射为体温** |
| `param_FiO2` | FiO₂ % | 68 | 26,186 | `fio2` | 同上 |
| `param_XiYangNongdu` | 吸氧浓度（单位空） | 67 | 7,797 | `fio2` 候选 | **单位/与 `param_FiO2` 优先级待确认** |
| `param_XiYangTuJing` | 名称未在本轮抽样中确认（待确认） | 113 | 30,315 | 待确认 | `BLOCKED` |
| `param_vent_peep` | PEEP/EPAP | 65 | 19,813 | 无对应 `MetricCode`（呼吸支持参数） | 未映射 |
| `param_vent_vt` | VTe ml | 63 | 19,636 | 无对应 | 未映射 |
| `param_vent_resp` | 呼吸频率（呼吸机） | 62 | 19,745 | `rr` 候选（与 `param_resp` 关系待确认） | 待确认 |
| `param_cvp` | 中心静脉压 mmHg | 37 | 10,610 | 无对应（可评估/展示） | 未映射 |
| `param_ETCO2` | 呼气末 CO₂（code 存在） | 44 | 14,782 | 无对应 | 未映射 |
| `param_niaoLiang` | 尿量 ml | 117 | 8,429 | `urine` 候选（需换算/时间窗确认） | 待确认 |
| `param_score_gcs_obs` | GCS 评分（str） | 66 | 22,984 | `gcs` 候选 | 需确认总分/分项结构 |
| `param_vent_peep`/`param_vent_vt`/`param_vent_resp` 等 | 呼吸机参数 | 62~68 | 19,636~19,813 | 无对应/部分 | 未映射 |

全局（非仅在院）：`bedside` 共 1,559 种 `code`；Top：`param_HR` 2,444,796、`param_spo2` 2,442,088、`param_resp` 2,437,793、`param_nibp_s` 2,186,633、`param_nibp_d` 2,182,864、`param_PR` 2,112,586、`param_nibp_m` 1,985,860、`param_XiYangTuJing` 1,825,070、`param_床头抬高30°~45°` 1,723,411、`param_Yishi` 1,561,821、`param_YaoYeti_in_hour` 1,539,526、`param_左瞳孔/光反射` 1,109,705、`param_score_gcs_obs` 1,076,637、`param_TiWei` 967,309、`param_FiO2` 945,813、`param_HuXiMoShi` 940,600、`param_vent_peep` 756,836、`param_vent_vt` 732,279、`param_T` 709,231。

**结论（生命体征映射）**：
- Dashboard 契约层：15/15 指标映射完整（`API_CONFIRMED`）。
- 源库层：SmartCare `bedside` 对 HR/SpO2/RR/NIBP/IBP/T/FiO2/呼吸机参数/尿量/GCS 等均有真实大量记录（`REAL_CONFIRMED`），但 `bedside.code → Java parameterCode → clinical-data` 的桥接在审计范围内**未找到实现/接口**；且 `param_TiWei` 为体位不是体温、`param_XiYangNongdu` 单位缺失，需在映射层显式排除/确认，避免误映射。
- DataCenter：**无任何生命体征/监护采集集合**；生命体征不能由 DataCenter 补齐。

### 3.4 检验/血气候选源参数（DataCenter 为主）

| 候选数据源（实测） | 内容/覆盖 | 时间范围 | 可映射到 Dashboard | 状态/限制 |
|---|---|---|---|---|
| `SmartCare.bGATemp` 111,021 | 血气分析事件；字段 `mrn/deptCode/eventExe/bedsides/status/inputTime/examCode/reportId`；仅 `mrn` 关联；在院 57/124（1,713 条）；最新 2026-11-16 16:52 | 2023-08-29~2026-11-16 | 候选 `lactate`、`pfRatio`（PaO2/FiO2）、pH/PCO2/PO2 等；需解析 `eventExe`/`bedsides` | `REAL_CONFIRMED`（源）；无直连/无参数映射 |
| `DataCenter.VI_ICU_EXAM` 732,566 | 检验/检查申请（`hisPid/name/code/authTime/collectTime/reportID/status`）；21,396 个 `hisPid`；血气 top：血气分析 35,847、JN_重症血气 31,815、重症血气 18,102 等 | `authTime` 2024-06-19~2026-11-16（`collectTime` 最早 2000-01-09 异常） | 检验项目目录/时间/报告关联 | `REAL_CONFIRMED`（源） |
| `DataCenter.VI_ICU_EXAM_ITEM` 55,471 | 当前检验明细切片：仅 129 个 `hisPid`；项目 top PO2/PCO2/PH 各 901、HCT 900、LAC 885、K+ 870、NA+ 869、P/F 697、FIO2 471；乳酸 `LAC`/`乳酸` 1,007 行 | **仅 2026-11-09~2026-11-16（8 天）** | 候选 `lactate/creatinine/bilirubin/platelets/pfRatio` 等 | `REAL_CONFIRMED`（切片；不能代表当前全量） |
| `DataCenter.VI_ICU_EXAM_ITEM_20261116` 2,417,367 | 历史/备份检验明细；5,482 个 `hisPid`；按关键词行数：乳酸 40,940（`lactate` 40,884 行，样本值单位 mmol/L、参考范围字段 `printRange`）、肌酐 26,485、胆红素 39,472、血小板 98,497、白细胞 28,038、降钙素原 7,136、P/F 或氧合指数 24,071、PH 32,177 | 2026-03-17~2026-11-16 | 候选 `lactate/creatinine/bilirubin/platelets/pfRatio` | `REAL_CONFIRMED`（源）；在院覆盖：乳酸 104/124（2,347 条）、血小板 99/124（4,844）、肌酐 98/124（1,031）、胆红素 102/124（1,530）、PaO2 87/124（6,031）；最近乳酸最新 2026-10-18~2026-11-16（104 人），指标单位/参考范围字段结构可用 |
| `SmartCare.bloodSugar` 302,865 | 床旁血糖结果（`pid/time/result/result...`） | — | 血糖（无对应 `MetricCode`） | `REAL_CONFIRMED`（源）；未映射 |
| `SmartCare.score` 中 `sofa`/`apacheII` | 见评分映射章节 | 2023-08-08~2026-11-16 | 候选历史评分快照（非检验时序） | `REAL_CONFIRMED`（源） |

**关键语义确认**：
- `VI_ICU_EXAM_ITEM.result` 为字符串结果（如数值型/文本型）；`unit`、`printRange`、`resultStatus`、`almFlag`、`seriousFlag` 可用于解析/质控；`authTime` 为审核时间。
- `VI_ICU_EXAM` 与 `VI_ICU_EXAM_ITEM` 通过 `examID`/`orderID`/`dataId` 关联；`VI_ICU_EXAM_ITEM_20261116` 与当前 `VI_ICU_EXAM_ITEM` 表结构同名、两者是否来自同一采集管道需联调确认（不同时间覆盖与患者数差距大）。
- `bGATemp.examCode`/`reportId` 与 `VI_ICU_EXAM` 的 `code`/`reportID` 是否存在对应关系：5 个样本通过 `inputTime ≈ authTime`（差 <1 分钟）与项目“血气分析”对齐，同一 reportID 需进一步抽样确认；目前只确认时间与项目一致，不能把 5/5 当作全量报告级对齐。
- DataCenter 检验数据 `hisPid` 与 SmartCare `patient.hisPid` 可 100% 匹配（`EXAM` 21,396/21,396、`EXAM_ITEM` 129/129）。

### 3.5 血气/检验映射的 Dashboard 覆盖

- Dashboard 只有 `clinical-data` 的 15 个观测指标，不包含完整检验项目（如 WBC、PCT、HCT、pH、PCO2、PO2 等）；这些项目若需展示，必须先由上游扩展 `clinical-data` 编码/DTO，再在 `PARAMETER_CODE_MAP`/`MetricCode` 增补；当前**未映射**。
- `smartCare.bGATemp` 与 `VI_ICU_EXAM_ITEM_*` 都不在 Dashboard 直连/已实现后端接口中；真实模式“检验趋势”仅消费 Java `clinical-data` 的 `LACTATE`（及其它 4 个待确认编码），其余为 `BLOCKED`。

---

## 4. 评分字段映射（`score`、`score_records`、`bedside` GCS）

### 4.1 评分集合结构（实测）

`score` 总量 4,464,341；覆盖 24,215 个 `pid`（匹配 `patient._id` 24,210，99.98%）；时间 2023-07-09~2026-12-10。`scoreType` 为空/缺失 2,306,895（51.67%）。主要有效类型：
- `gcsScore` valid 1,071,530；`painScore` 206,646；`rass` 149,810；`bradenScore` 95,470；`apacheII` valid 11,852；`sofa` valid 1,597；`earlyWarningScore` 23,036；`deliriumScore` 47,410 等。
- 子文档结构：
  - `gcsScore` 子对象 `{score, eye, sport, t}`；`rass` 为数值字段；`bradenScore` 子对象含 `feel/damp/activityAbility/moveAbility/nutritionAbility/frictionAndShear/...`；`painScore` 子对象（未展开）。
  - `apacheII` 子对象 `{totalScore,scoreDate,editDate,isValidate,gcs,hr,temp,bp,k,na,ph,rr,wbc,yaji,age,...}`；`total` 0~47 全为数值（11,852/11,852）。
  - `sofa` 子对象 `{totalScore,scoreDate,editDate,huXi,plt,tbil,xunHuan,cr,gcs,startTime,endTime}`；`total` 0~22，数值 1,583/1,597（99.12%），14 条非数值/缺失。

### 4.2 映射表

| 源字段（SmartCare） | Dashboard/适配器字段 | 映射证据/口径 | 状态 |
|---|---|---|---|
| `score.scoreType=gcsScore`、`score.gcsScore.score`（总分/子项） | `Patient`/组织页 GCS、SOFA CNS 子项候选；真实模式 `Metrics` `gcs` | Dashboard 适配器不读 `score` 集合；真实模式 GCS 只能由 `clinical-data` 的 `GCS` 编码进入（已映射）。本地评分模块 `lib/sofa.ts` 只做阈值计算 | `REAL_CONFIRMED`（源）；层 A 未实现（`BLOCKED`） |
| `score.scoreType=rass`、`rass` 数值 | 镇静评估展示/趋势 | 真实模式无对应观测编码/DTO 字段 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（接入） |
| `score.scoreType=painScore`/`cpot`/`bps` 等 | 疼痛评估 | 同上 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED` |
| `score.scoreType=bradenScore` + 子项 | 压疮风险/护理评估 | 同上；patient_card 的 `pressureDamageRisk` 是否来源于此未证实 | `REAL_CONFIRMED`（源）；`BLOCKED`（上游计算） |
| `score.scoreType=sofa` + `total`/`sofa.*` | 器官评估 SOFA 子项/总分历史快照 | Dashboard `lib/sofa.ts` 由观测指标实时计算 SOFA（`pfRatio/platelets/bilirubin/map/norepinephrine/epinephrine/dopamine/dobutamine/gcs/creatinine/urine`），**不读取 `score`**；`mapBackendAssessment` 固定 `sofa:null`（Java 无 SOFA 自动评分） | `REAL_CONFIRMED`（源）；层 B `API_CONFIRMED`（本地计算）；无后端 SOFA 映射（`BLOCKED`） |
| `score.scoreType=apacheII` + 子项 | APACHE II 评分 | Dashboard **无 APACHE II 计算/接口/页面**；`score.apacheII` 只可作候选历史数据源 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（功能） |
| `score_records`（34,688 条；298 患者；2026-03-25~2026-03-31） | 规则/AI 分析结果 | 字段包含 `score_type/bundle_type/status/qsofa/sofa_score/sofa_delta/...` 及模型/风险字段（`risk_score/severity/recommendation/model_backend/model_available/model_path` 等）；Dashboard **未接入** `score_records` 集合 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（接入） |
| `bedside.code=param_score_gcs_obs` | GCS 观测（`gcs`） | 在院 66/124（22,984 条）；`configParam` 名称“GCS评分”，type str；与 `score.gcsScore` 在院覆盖同为 66 人 | 候选源 `REAL_CONFIRMED`；到 `clinical-data.GCS` 未实现（`BLOCKED`） |
| `score_records` 中 `sepsis_bundle_tracker` 542 条 | ICU-05 患者级 Bundle（`lib/icu05-window.ts` 仅格式/窗口参考） | `bundle_elements` 3 项全 pending、fluid 全 not_applicable；无 `pending_review` | `REAL_CONFIRMED`（源，但内容不足）；接入 `NOT_IMPLEMENTED` |

### 4.3 SOFA 计算输入映射完整性（`lib/sofa.ts` 输入 ← Dashboard 观测契约）

| SOFA 子项 | 需要的输入（`SofaInputs`） | Dashboard 观测契约是否有来源 | 源库候选 | 缺口 |
|---|---|---|---|---|
| 呼吸 | `pfRatio`、`respiratorySupport` | `PF_RATIO` 已映射（实际返回待确认）；`respiratorySupport` **无编码/无映射** | PaO2/FiO2 可由检验/血气计算；呼吸支持见 `deviceBind(type=vent)`/`ZYYZ` 通气医嘱 | 呼吸支持同时刻配对缺失 → 呼吸子项可能只能下限/不完整 |
| 凝血 | `platelets` | `PLT` 已映射（实际返回待确认） | `EXAM_ITEM` 血小板（在院 99/124） | 无 |
| 肝 | `bilirubin` | `TBIL` 已映射（实际返回待确认） | `EXAM_ITEM` 胆红素（在院 102/124） | 无 |
| 循环 | `map`、`norepinephrineDose/epinephrineDose/dopamineDose/dobutamineDose`（µg/kg/min） | `MAP` 已映射；**血管活性药剂量无编码/无映射** | `ZYYZ` 有升压药医嘱名/剂量字段（`dose/unit/exeMethod`），但为**医嘱**，非实际给药执行时序；`drugExe` 有执行/药品明细（`drugList` 等）但为 SmartCare 集合，后端无接口；`score_records` 含 `on_vasopressor`（仅 7 天） | 剂量/体重/执行时序缺失，剂量 null=未知，不能按 0；`map` 与升压药同时刻配对缺 |
| 神经 | `gcs` | `GCS` 已映射；`score.gcsScore`（在院 66/124）、`bedside.param_score_gcs_obs`（66/124）候选 | `score_records.sofa_score/gcs`（7 天） | 无 |
| 肾 | `creatinine`、`urine`（24h 尿量汇总窗口） | `CREA`、`URINE_OUTPUT` 已映射（实际返回待确认） | `EXAM_ITEM` 肌酐（在院 98/124）、血小板等；`bedside.param_niaoLiang`（在院 117/124，8,429 条，单位/时间桶待确认）；`configLiquidBalance` 存在但未证实 | 尿量覆盖小时数/完整 24h 窗口无法从 Dashboard 契约确认（`URINE_OUTPUT` 为 mL/h 小时桶）；缺失时 `SofaInputs.urine=null` → 不全 |

**SOFA 映射结论**：Dashboard 侧 `sofa.ts` 计算函数与 6 子项规则完整（`API_CONFIRMED`，有测试），但真实数据的**呼吸支持、升压药剂量/执行、尿量完整时间窗**映射缺失；源库虽存在部分候选（`ZYYZ`、`drugExe`、`bedside`、检验），均未接到 `clinical-data` 观测编码。因此真实模式 SOFA **必然不完整或不可评估**，只能展示已知下限/缺失项，不能冒充权威评分（与 `lib/sofa.ts` 口径一致）。源库另有 `score.sofa` 1,597 条历史快照（在院仅 1 人），但不能替代实时计算。

---

## 5. 医嘱、给药执行、护理与设备映射

### 5.1 医嘱与用药执行

| 源库（实测） | 关键字段 | Dashboard 相关契约 | 映射状态 | 说明 |
|---|---|---|---|---|
| `SmartCare.drugExe` 2,343,852 | `pid,mrn,ordersIDFull,orderGroup,status,orderTime,startTime,endTime,drugList,drugActionList,methodCode,liquidAmount,liquidExe,...` | 干预契约 `interventions[]`（`type/startTime/endTime/dose/doseUnit`） | `NOT_IMPLEMENTED`（无适配器） | 在院 103/124（41,184 条）；状态 finished 2,089,489 / invalid 163,352 / ready 75,869 / working 13,183 / paused 1,959；真实模式 `sepsis-java` 下 `interventions: []`（明确不造数） |
| `SmartCare.nurseOrder` 357,170 / `nurseOrderExe` 4,041,651 | `pid,nursePlanId,nurseMeasure,planStartTime,startTime,status` 等 | 医嘱/护理执行 | `NOT_IMPLEMENTED` | 字段结构已确认；无 Dashboard 接口 |
| `DataCenter.VI_ICU_ZYYZ` 8,562,033 | `pid,mrn,orderID,orderName,orderType,orderTime,planTime,reviewTime,stopTime,status,orderYaoCode,dose,unit,exeMethod,freq,orderDoctor,...` | 医嘱看板/趋势、血管活性药/通气/抗生素/CRRT 医嘱 | `REAL_CONFIRMED`（源）；Dashboard 无映射（`NOT_IMPLEMENTED`/`BLOCKED`） | 在院 124/124 有医嘱（临时 96,864、长期 12,171）；关键词计数（全量、按医嘱名）：crrt 17,945、气管插管 29,119、气管切开 5,463、深静脉/中心静脉/PICC 70,923、纤支镜/支气管镜 27,061、通气 102,106、血培养 14,798、乳酸 212,822、血管活性药 69,804、抗生素 122,118、ECMO 1,425、IABP 220、俯卧位 934；`dose/unit` 存在但为医嘱剂量，不等于执行剂量；`status` 已执行 7,056,611 / 已停止 1,367,577 / 已取消 132,290 / 待审 5,307 / 审核 230 / null 18（`status=已执行`是医嘱状态，非给药执行确认） |
| `DataCenter.VI_ICU_HSZ_YYZXJL` 3,619,551 | `pid,mrn,orderID,planTime,checkTime,exeTime,finishTime,speed,status,note` | 护理执行/输注速度候选 | `REAL_CONFIRMED`（源）；未映射 | 已执行 2,731,893 / 未执行 625,759 / 取消 236,945 / 结束 20,359 / 暂停 2,781 / null 1,372 / 其他 442；`exeTime` 空 698,236（19.29%）；在院 123/124（51,302 条） |

**干预契约映射缺口**：`Intervention` 需要 `type/startTime/endTime/dose/doseUnit`；若由 `ZYYZ` 或 `drugExe` 推导：`orderName`/`drugList`→type 需字典；`orderTime/planTime` 不是实际 `startTime`；`dose/unit` 仅在医嘱层；真正执行时序在 `HSZ_YYZXJL.exeTime`/`drugExe.startTime/endTime`，但有 19.29% `exeTime` 缺失；这些均未由上游接口映射，`BLOCKED`。

### 5.2 护理记录/提醒

| 源库（实测） | 关键字段 | 候选 Dashboard 用途 | 映射状态 |
|---|---|---|---|
| `SmartCare.nurseRecords` 919,337 | `pid,name,desc,time,templateName,templateCode,valid,deptCode,reviewer,...` | 护理记录文本/时间轴；模板计数（血气、CRRT上机 359、气管插管 386、纤支镜检查 514 等） | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（无接口/无字段映射）；在院 124/124（10,164 条）；`templateName` null 875,811 |
| `SmartCare.nurse_reminders` 220,900 | `patient_id,bed,dept,deptCode,score_type,code,rule_id,name,last_score_time,due_at,created_at,is_active,severity,resolved_at,extra,resolve_reason` | 护理提醒/预警（`NURSE_TURNING_HIGH` 71,910+58,777、`NURSE_PAIN` 14,577、`NURSE_RASS` 9,110+6,415、`NURSE_BPS` 6,692、`NURSE_CPOT` 6,692、`NURSE_GCS` 5,857+5,394、`NURSE_BRADEN` 4,021、`NURSE_CAM_ICU` 3,429 等） | `REAL_CONFIRMED`（源）；Dashboard 无映射（`NOT_IMPLEMENTED`）；在院 124/124（10,801 条） |
| `DataCenter.VI_ICU_HSZ_YYZXJL` | 同上 | 护理执行记录 | `REAL_CONFIRMED`（源）；未映射 |
| patient-card 模型 `nursingLevel` / `responsibleNurse` | 无直接 Dashboard 字段；源 `patient.nursingLevel`/`patient.responsibleNurse` | 护理级别/责任护士展示 | `BLOCKED`（口径未确认） |

### 5.3 置管、导管与设备

| 源库（实测） | 关键字段/分布 | 候选 Dashboard 用途 | 映射状态 |
|---|---|---|---|
| `SmartCare.tubeExe` 76,428 | `pid,name,type,body,startTime,endTime,...`；类型 top：尿管 13,124、动脉导管 7,205、留置针 6,417、气管插管 6,040、胃管 5,982、中心静脉导管 4,220（`中心静脉导管` type；另有 `name=中心静脉管` type=`中心静脉导管` 1,568）、气切套管 1,280、透析管 1,168、PICC管 1,016、ECMO 164 等 | 置管/导管/侵入性操作；在院 95/124（794 条） | `REAL_CONFIRMED`（源）；Dashboard `workspace-data.ts` 真实模式扩展数据未接入（`NOT_IMPLEMENTED`） |
| `SmartCare.deviceBind` 5,031 | `pid,bed,deviceID,onlineID,type,model,deviceName,bindTime,unBindTime,...`；type：vent 4,780、monitor 250、crrt 1；在院 53/124（70 条，51 条 `unBindTime=null`） | 设备绑定/呼吸机状态候选；`deviceBind(type=vent)` 可作呼吸支持同时刻候选 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（未映射） |
| `SmartCare.deviceOnline` 364 | `deviceID,lastBed,curBed,dataStartTime,dataStopTime,isConnected,deptCode,deviceType,...` | 设备在线/床位占用候选 | `REAL_CONFIRMED`（源）；未映射 |
| `SmartCare.deviceCap` 14,796,259 | `code,time,strVal,floatCount,type,dataType,unitCode,valid,status,deviceID,deptCode,deviceName,...` | 高频设备采集参数（呼吸机/监护仪参数） | `SCHEMA_CONFIRMED`/`REAL_CONFIRMED`（存在与索引）；**Dashboard 未映射**，未验证 `code` 与观测契约对应 |
| `SmartCare.prone_session` 111 | `pid,startTime,endTime,durationHours,pfImprovementRate,preBgaId,postBgaId,...` | 俯卧位通气会话 | `REAL_CONFIRMED`（源；2026-05-30~2026-11-16）；未映射 |
| `DataCenter.VI_ICU_PATOPER` 5,448 | `pid,mrn,operName,operStartTime,operEndTime,doctor,...`；关键词：CRRT/血液净化/透析 5、气管切开 193、纤支镜 13、ECMO 1、气管插管 0、深静脉/中心静脉/PICC 0、俯卧位 0；在院 24/124（26 条） | 手术/操作记录（**不能替代 CRRT 治疗专有记录**） | `REAL_CONFIRMED`（源）；未映射；`CRRT` 专有数据缺失（`NOT_IMPLEMENTED`） |
| `DataCenter` 无独立设备/监护/CRRT 治疗表 | — | 不能补足 | 缺失 |

**结论**：置管/设备真实数据集中在 SmartCare（`tubeExe/deviceBind/deviceOnline/deviceCap/prone_session`）+ DataCenter 手术表（`PATOPER`）；Dashboard 真实模式均未接入，扩展区域不造数。CRRT **治疗执行/剂量**无专有集合，`PATOPER` 仅 5 条关键词、`deviceBind` 仅 1 条 `crrt`；`ZYYZ` 17,945 条为医嘱名关键词，不等于 CRRT 实际执行。→ 不能宣称 CRRT 专有数据已完成。

---

## 6. 预警、提醒与处置映射

### 6.1 Dashboard 预警契约（层 B，`API_CONFIRMED`）

来源：`sepsis-java` `GET /api/v1/alerts?scope=department&page&size`；处置 `POST /api/v1/alerts/{id}/review`（DOCTOR 角色 + `Idempotency-Key` + `expectedVersion`；乐观锁/版本冲突错误）。`mapping.ts` 的 `mapSepsisJavaAlerts` 映射：

| 上游字段 | Dashboard `Alert` 字段 | 映射规则 |
|---|---|---|
| `id` | `id` | 字符串 |
| `patientId` + `encounterId` | `patientId`/`stayId` | `internalPatientId` / `internalStayId` 与患者映射同源 |
| `patientLabel`/`patientName` | `patientName` | 空显示规则由页面处理 |
| `bed` | `bed` | 字符串 |
| `kind`/`type` | `type` | 含 `qsofa` → `qsofa`，否则 `sepsis` |
| `severity` | `level` | `critical/high` → `high`；`warn/medium` → `warn`；否则 `watch` |
| `reason`/`title`/`kind` | `title` | 回退链 |
| `status` | `status` | `pending/deferred→pending`；`acknowledged→acknowledged`；`confirmed/closed→resolved`；`rejected→ignored` |
| `createdAt`/`triggeredAt` | `time` | `validTime`；缺失 → 空并在 evidence 记“触发时间未知” |
| `reviewedBy`/`reviewedAt`/`acknowledgedAt` | `handledBy`/`handledAt` | `validTime` |
| `version` | `version` | 数值 |
| `baselineSofa/currentSofa/sofaDelta/lactate/map/urine/qsofa` | `evidence.*` | 透传数值或 null |
| `reason` | `evidence.reason` | 原文 |
| 无 | `evidence.window` | 固定 `Java 后端预警（权威）` |

### 6.2 SmartCare 预警源数据（未直连）

- `alert_records` 8,268 条；2026-11-10~2026-12-06；64 种 `alert_type`；在院 124/124（7,563 条）。
  - 字段：`rule_id,name,category,alert_type,severity,parameter,condition,value,patient_id,patient_name,bed,dept,deptCode,device_id,source_time,created_at,is_active,alert_domain,clinical_severity,priority,workflow_urgency,source_type,response_target_seconds,escalation_policy,display_tone,owner_role,route_targets,escalation_targets,classification_confidence,escalation_after_minutes,extra,explanation,lifecycle_updated_at,resolve_reason,resolved_at,view_actor,view_source,viewed_at,related_id`。
  - Top 类型：`forecast_threshold_breach` 703、`nutrition_start_delay` 647、`liberation_bundle` 632、`integrated_risk_reasoning` 603、`nurse_reminder` 538、`multi_organ_deterioration_trend` 395、`weaning` 350、`vap_bundle_missing` 278、`sofa` 263、`qsofa` 230 等；脓毒症相关：`sepsis_bundle_overdue_3h` 50、`septic_shock_escalation` 45、`sepsis_bundle_overdue_1h` 21、`sepsis_escalation` 7 等。
  - 状态/生命周期字段存在，但 Dashboard 真实预警只认 Java `/api/v1/alerts`（权威）并把本地 Mongo 当审计镜像；`alert_records` 与 Java 预警实体的字段对应关系**未在审计中证实**。`alert_outcomes` 为空（0）；`conventionalWarnRecord` 8,723、`criticalValue` 14,285、`nurse_reminders` 220,900 均未映射到 Dashboard 预警契约。
- 数据源状态：`REAL_CONFIRMED`（源）；真实模式预警契约 `API_CONFIRMED`；真实联调 `BLOCKED`。

### 6.3 风险/模型与科室优先级

| 接口/字段 | Dashboard 契约映射 | 状态 |
|---|---|---|
| `GET /api/v1/quality/ward-priority` | 科室优先级（asOf/ruleVersion/cases） | 代码调用存在（`lib/adapters/index.ts`）；真实联调未做，`BLOCKED` |
| `GET /api/v1/models/status` | `mapModelStatus()`：`realModelRunning`/`ready`/`available`/`status=ready` → `available`；`version`、`detail` | `API_CONFIRMED`；真实模型状态未知 |
| `lib/risk-view.ts` | `model.prediction` 真实模式恒 `null`；仅趋势规则；7 项风险任务 | 本地代码（`API_CONFIRMED` 参考）；无真实模型预测映射 |
| SmartCare `score_records` 中 `temporal_risk_scanner` 293（`model_backend/model_available/model_path` 字段 293 条）、`arc_risk` 10,311、`proactive_management` 4,841、`weaning_assessment` 5,608（`risk_score/severity` 5,608 条）、`integrated_risk_reports` 641、`ai_monitor_logs` 61,262、`llm_call_logs` 2,880、`clinical_tasks` 10,431、`pulse_events` 22,102 | 无 Dashboard 映射 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED`（接入）；模型/特征/版本/性能证据不足（`BLOCKED`） |

---

## 7. 脓毒症 / 感染性休克映射

| 源字段/集合（实测） | Dashboard 映射/候选 | 状态 | 说明 |
|---|---|---|---|
| Java `GET /api/v1/patients/{id}/sepsis-assessment` | `mapBackendAssessment()`：`screeningStatus` → `sepsis`（`review_required=true`、`not_triggered=false`、其余 `null`）；`qsofa` → `qsofa`；`screeningLabel/status` → `level`；`engine/ruleVersion` → `ruleVersion`；`asOf/assessedAt` → `assessedAt`；`findings` → `evidence`；`missingFeatures` → 缺失证据；`sofa` 固定 `null` | `API_CONFIRMED`（契约）；真实联调 `BLOCKED` | 无 SOFA/感染确诊结论；`unavailable/review_required/insufficient_data/not_triggered` 四态 |
| SmartCare `diseaseDiagnosis` 517（2023-08-23~2026-08-25） | 无映射 | `REAL_CONFIRMED`（源）；未接入 | `propertyType`：shockDiagnosis 300、septicShock 171、sepsisShock 30，其余 respirator 8、vascularInfection 6、urinaryTractInfection 2；字段含 `septicShock/sepsisShock/shockDiagnosis/diseaseType/diagnosisTime` 等；在院 0 |
| SmartCare `infectionShock` 97（2023-11-20~2024-09-08）、`infectionShockV2` 30 | 无映射 | `REAL_CONFIRMED`（源，陈旧/稀疏）；未接入 | 字段 `h3Over/group1H/group3H/group6H/diagnosisTime/...`；在院 0 |
| SmartCare `DanBZYujing` 28,488（仅 2023-10-18~2023-10-23） | 无映射 | `REAL_CONFIRMED`（源，仅 6 天，陈旧）；未接入 | 4 类各 7,122（Aki/Sepsis/Vancomycin/MyocardialInfarct）；不能作现患率 |
| DataCenter `VI_ICU_ZYBR.ruYuanDiagnose` 关键词匹配 661/25,265（2.62%）；`VI_ICU_ICD` 匹配脓毒症/感染性休克/败血症 121 条 | 无映射 | `REAL_CONFIRMED`（文本线索）；未接入 | 仅为诊断文本/ICD 字典线索，不是结构化脓毒症事件，不能用于 ICU-05 分母/完成判定 |
| `VI_ICU_ZYYZ` 关键词：血培养 14,798、乳酸 212,822、抗生素 122,118、血管活性药 69,804 | 候选感染/治疗证据 | `REAL_CONFIRMED`（源）；未映射 | 医嘱≠执行/培养结果；不可直接当感染确诊或 Bundle 完成 |
| 血培养结果/药敏 | 未见独立结构化集合/观察结果 | — | DataCenter `EXAM_ITEM` 中培养项目未见专项统计；SmartCare 未见培养结果集合；**缺** |
| 感染事件（疑似感染/培养-抗生素配对） | Dashboard `lib/sepsis.ts` 需要 `infectionPaired`、`suspectedInfectionHour` | 无真实接口/数据映射 | `lib/infection.ts` 仅本地演示/测试用；真实模式缺感染事件来源 |

**总体**：脓毒症/感染性休克相关的历史结构化表（`diseaseDiagnosis`、`infectionShock*`、`DanBZYujing`）均陈旧或稀疏，且不在 Dashboard 后端路径中；当前可用的真实映射只有 Java `sepsis-assessment` 的筛选状态/qSOFA/规则版本/findings（且 `sofa=null`，无感染结论）；不能声称已具备真实脓毒症/感染性休克识别数据链。

---

## 8. ICU-05 质控映射（`icu_monthly_summary` / `score_records` / `icu_indicator_detail_cache`）

### 8.1 源表 `icu_monthly_summary` 结构（实测）

- 集合 1,151 行；23 个指标：`ICU-00`~`ICU-19`、`ICU-05-1h`/`-3h`/`-6h`、`CAUTI`；期间 2025-01~2026-12。
- ICU-05 三个指标 153 行（各 51 行），字段全集包括：
  `dept_code, indicator, period, calc_duration_ms, denominator, numerator, updated_at, value, value_type, data_available, override_count, excluded_den, excluded_num, new_shock_count, old_shock_count, raw_den, raw_num, shock_diff, site_confirmed_count, site_unconfirmed_count, sofa2_mean, sofa2_scored_count, candidate_den, candidate_mode, diagnosis_based_count, high_probability_count, not_candidate_count, pending_review_count, probable_count, raw_candidate_count, formal_excluded_count, formal_included_count, formal_pending_count, formal_unknown_count, no_history_count, census`（不同行字段稀疏）。

### 8.2 与 Dashboard `QualitySummary` 契约的映射（层 B → 层 A 待联调）

| Dashboard `QualitySummary` 字段（`lib/quality-adapter.ts`） | 期望上游新透传字段 | 源表候选字段 | 映射状态 |
|---|---|---|---|
| `denominator` | `strictDenominator` | 144 行仅有 `denominator`；9 行（2026-08~10 汇总行）`denominator=formal_included_count`、且有 `formal_*` 分项 | `API_CONFIRMED`（契约）；源表到契约 `BLOCKED` |
| `completed` | `formalCompleted` | `numerator`（9 行 `formal_included_count - ?` 未直接给完成数；`numerator` 为分子） | `BLOCKED` |
| `incomplete` | `formalIncomplete` | 无直接字段（分母−分子未拆未知完成；9 行也无 `formal_incomplete` 字段） | `BLOCKED` |
| `pendingReview` | `pendingReview` | `pending_review_count`（84/153 行，行级合计 2,061；1h/3h/6h 各 687） | `REAL_CONFIRMED`（源，部分行）；契约 `API_CONFIRMED` |
| `notEvaluable` | `notEvaluable` | 无独立字段；`data_available` 出现 87 行（非等价于不可评估计数） | `BLOCKED` |
| `missingData` | `dataMissing` | 无独立字段 | `BLOCKED` |
| `unknownCompletion` | — | `formal_unknown_count` 仅 9 行（合计 0）；多数行无 | `BLOCKED` |
| `rawDenominator` / `sourceDenominator` | `rawDenominator` | `raw_den`（86 行，行级合计 3,978）；`candidate_den`（84 行，合计 3,978）；`raw_candidate_count`（84 行，合计 4,635） | `REAL_CONFIRMED`（源，字段稀疏） |
| `excluded` | — | `not_candidate_count`（84 行）、`formal_excluded_count`（9 行，合计 4,881）；`excluded_den` 全 0、`excluded_num` 全 0 | `REAL_CONFIRMED`（源，口径待确认） |
| `denominatorComplete` | `denominatorComplete` | 无该字段；9 行有 `formal_*` 但无完整性布尔 | `BLOCKED` |
| `ruleVersion` | `ruleVersion` | 源表无 `ruleVersion` 字段；仅 `candidate_mode`（84 行 `active`，其余 null）和 `updated_at` | `BLOCKED`（版本不可追溯） |
| `candidateMode` | `candidate_mode` | `active`（84 行）/ null | `REAL_CONFIRMED`（部分） |
| 患者明细 `patients[]` | `/api/indicators/{code}/detail` | `icu_indicator_detail_cache` 1,547 行仅 `code/dept_code/part/period/count/patients/updated_at`，**无 ICU-05 行**（0 条），无患者级 ICU-05 明细 | `BLOCKED` / 缺明细 |
| 趋势 `trend` | `/api/indicators/{code}/trend` | 无直接源表；可从 `icu_monthly_summary` 按月聚合 `value/denominator/numerator`（注意零分母/脏行） | `BLOCKED` |

### 8.3 ICU-05 源表关键实测与注意事项（映射相关）

- 行级：`pending_review_count` 84/153 行（54.90%），>0 78 行；字段行级合计 2,061（含汇总+科室行重复）。`candidate_den` 84 行合计 3,978；`raw_den` 86 行合计 3,978；`candidate_den/raw_den` 与 `denominator` 相同。
- `formal_*` 字段只在 9/153 行出现（2026-08~10 三个指标的汇总行）：合计 included 1,680 / pending 657 / excluded 4,881 / unknown 0 / no_history 345 / 该 9 行 raw_candidate 2,337（`268×3 + 259×3 + 252×3`；`raw_candidate_count` 全部 84 行合计为 4,635）；这些行 `denominator=formal_included_count`，与“pending 不入分母”口径一致；其余 144 行无 formal_*，`denominator` 是否含 pending 不可确认。
- 零分母 41 行；其中 8 行 `denominator=0 & value=0 & data_available=true`（违规显示 0%）：2025-09 的 1h/3h 汇总行、2026-11 的 3439 科室行（1h/3h/6h）、2026-12 的 1h/3h/6h 汇总行。
- 脏 `dept_code`：汇总行（57/153）`dept_code` 为 `配置时认真选择正确的科室,3439,...` 占位文本+科室串；干净科室行 96/153。汇总与科室行不可混加：2026-10 1h 汇总 177/1 vs 3439 99/1 + 2927 35/0 = 134≠177；2026-11 1h 汇总 155/2 vs 3439 0/0 + 2927 3/0 = 3≠155；2026-12 1h 仅汇总 0/0。
- `icu_indicator_detail_cache` 1,547 行，字段只有 `_id,code,dept_code,part,period,count,patients,updated_at`，无 `indicator`/ICU-05 明细；`detailCacheIcu05=[]`（0 行）。`icu_indicator_exclusion` 0 行。
- `score_records` 中 `sepsis_hour1_bundle` 542 条/211 患者：2026-03-25~2026-03-31；`status` overdue_3h 526、overdue_1h 10、pending 6；`compliant_1h` true 0、false 536、null 6；`bundle_elements`：首剂抗生素/乳酸/血培养 completed 均 0/542；`fluid_resuscitation` not_applicable 542；无 `pending_review`。该表的“pending”是超时计时状态，不是人工待复核 `pending_review`。
- `bundle_compliance_daily` 10 行（2026-06-22~2026-12-06；3439/2927；`abcdef/vap/clabsi/cauti` 质控 Bundle，非 ICU-05 脓毒症 Bundle）。
- `DataCenter.VI_ICU_QUALITY` 66 行 + `VI_ICU_QUALITY1` 13 行：仅 2 个医院级指标（`HosShouZhiHuanZheTotalNum`、`HosShouZhiHuanZheTotalChuangRiNum`），**无 ICU-05/ICU-01..19 指标**；不能用于 ICU-05 质控。

### 8.4 口径冲突提示（P0 联调待确认）

`lib/quality-adapter.ts` 旧响应回退逻辑中：
- 当 `candidate_mode=active` 且 `excluded_den=0` 时，把 `denominatorIncludesPending=true`、`completedIncludesPending=true`，并要求 `pendingCompleted` 才能扣减 pending 完成数；若缺 `pendingCompleted`，`completed=null`、完成率抑制。
- 但源表 2026-08~10 的 9 行 `formal_*` 显示 `denominator=formal_included_count`（pending 已被排除），`raw_candidate_count = formal_included_count + formal_pending_count`；同时 2026-11 汇总行 `denominator=155` 无 formal_* 字段、`pending_review_count=59`，无法判断 155 是否已扣除 59。
- 因此**不能仅凭源表 `candidate_mode=active` 套用旧 active 假设**；必须联调确认上游 `strictDenominator/formalCompleted/formalIncomplete/pendingReview/denominatorComplete/ruleVersion` 新透传字段，或确认源表 `denominator` 的精确口径。当前 Dashboard 对旧形状会抑制完成率（符合“分项不全不得显示 0%/不冒充”要求），但需避免错误扣减、也需让新透传字段实际返回。

---

## 9. 科室、床位与科室统计映射

| 源字段（实测） | 候选 Dashboard | 映射/口径 | 状态 |
|---|---|---|---|
| `SmartCare.department` 12 行：11 个真实 ICU 科室码（3439/2927/2915/3442/3414/3412/2964/2953/3409/3487/3452）+ 1 条占位 `配置时认真选择正确的科室` | 科室下拉/范围 | 路径/宿主范围 `deptCode`；`department` 1 条脏数据需过滤 | `REAL_CONFIRMED`（源，含脏数据） |
| `SmartCare.configBed` 161 行；字段 `_id,hisName,showName,centralName,deptCode,_class,bgaName,anaName`；11 科室 | 科室统计 `totalBeds`/床位配置 | 无 `status/patientId`，空床/占用必须由 `patient(status=admitted).deptCode+hisBed` 推导；124/124 在院匹配 `configBed`；`(deptCode,hisBed)` 唯一 124/124 | `REAL_CONFIRMED`（源）；“真实空床配置”不存在（`BLOCKED`） |
| `patient` admitted 124 / `configBed` 161 | `DepartmentStats.totalBeds=161`、`occupied=124`、`emptyBeds=37`、`usageRate=77.02%` | 在院按 `status=admitted` 过滤；分科室占用 37.5%~93.55%（见对账报告） | 源 `REAL_CONFIRMED`；Dashboard 真实模式 `department-stats.ts` 由适配器患者截面计算（`API_CONFIRMED`；真实联调 `BLOCKED`） |
| `DataCenter.VI_ICU_ZYBR` 在科 127（11 科室） | 科室分布对账 | 与 SmartCare 124 差 3 人；deptMismatch 0 | `REAL_CONFIRMED`（源，用于对账） |
| 流量指标：`admissionsToday/transfersIn/transfersOut/dischargesToday` | `DepartmentStats` 字段 | 真实模式无接口 → 恒 `null`（未接通），`department-stats.ts` 不从其他表推算 | `NOT_IMPLEMENTED` / 明确空值 |
| `avgLosDays` | `DepartmentStats.avgLosDays` | 由入科时间计算；缺失患者计数 `losMissing`，不编造 | 真实模式依赖 `admittedAt`；**待联调**（`BLOCKED`） |
| `VI_ICU_KSXX` 1,360（匹配 ICU 11 科室码 11 行）、`VI_ICU_YLZ` 262（匹配 0 行） | 科室/医疗组字典 | 编码体系不一致，不能直接用于移动端科室/医疗组映射 | `REAL_CONFIRMED`（源）；`BLOCKED`（映射） |
| `DataCenter.VI_ICU_ZYYZ`/`HSZ_YYZXJL` 含 `deptCode`? | 流量/操作统计 | 未在 Dashboard 使用；且无接口 | `NOT_IMPLEMENTED` |

**床位/科室映射结论**：`configBed` 是纯配置字典（161 床），无实时占用字段；Dashboard 真实模式只能从患者截面推导占用率（124/161=77.02%），“真实空床/床位实时状态”在源库与代码中均不存在（`NOT_IMPLEMENTED`/`BLOCKED`）；流量指标无真实接口，保持 null，不派生。

---

## 10. 时间轴/回放与时间字段映射

| 内容 | 源/契约 | 映射与口径 | 状态 |
|---|---|---|---|
| 时序截面 | Dashboard 统一快照 `asOf`（真实模式患者/观测/预警） | `ClinicalDataAdapter` 以 `asOf` 绝对时间截面过滤；观测以 `eventTime`；超过 `asOf+5min` 未来剔除；缺失入科时间不参与住院时长 | `API_CONFIRMED`（契约） |
| 时间轴事件 | `lib/timeline-events.ts` 本地装配观测/预警/评分等 | 真实模式由已映射的 `clinical-data` + Java alerts 等装配（无专用时间轴接口）；`BLOCKED`（联调） | `API_CONFIRMED`（代码） |
| 回放 | `/api/replay`；演示用种子小时回放；真实模式 72h 窗口/绝对时间 | `docs/REAL_DATA_MAPPING.md`：真实回放仅局部/待联调；历史 stay 不可指定；`patient-card` 模式无时序（观测为空） | `DEMO_ONLY`（完整回放）/`BLOCKED`（真实） |
| 时间字段来源 | SmartCare `bedside.time`；`patient.admissionTime/icuAdmissionTime`；DataCenter `authTime/collectTime/orderTime/planTime/exeTime/operStartTime/reportTime` | 观测 `eventTime` 与 `ingestTime` 分离；数据时效阈值见 `lib/data-quality.ts`（STALE_HOURS：生命体征 2h、GCS 4h、乳酸 8h、PF 12h、检验 24h；现场确认待办） | `REAL_CONFIRMED`（源时间字段）；`API_CONFIRMED`（契约） |
| 异常时间 | `bedside` 未来 966 条（最大 2030-11-03）、最早 2001-01-13；`nurseRecords` 未来 1 条（2027-01-02）；`VI_ICU_EXAM.collectTime` 最早 2000-01-09；DataCenter 核心表最新 2026-11-16~18 | 适配器剔除未来/1970 时间并计数；数据源滞后约 38 天（相对 2026-12-25） | `REAL_CONFIRMED`（异常）；需清洗 |
| 回放/时间轴数据源 | 生命体征观测在 SmartCare `bedside`（无 DataCenter 等价物）；SmartCare `bedside` 最新 2026-11-17；DataCenter 主表止于 2026-11-16 | 真实“当前时刻”回放/时间轴不能用库内最新记录冒充当前 | `BLOCKED` |

---

## 11. AI / Agent 与实时推送字段映射

| 能力/接口 | Dashboard 现状 | 源库候选（实测） | 映射状态 |
|---|---|---|---|
| `POST /api/agent`（问答） | `lib/ai-provider.ts`：`AGENT_API_BASE_URL` 未配置 → 503 不生成假结果；有 Provider 抽象/校验/超时错误语义 | SmartCare `llm_call_logs` 2,880、`ai_monitor_logs` 61,262、`clinical_document_drafts` 20、`whatif_query_log` 48、`ai_generated_content_logs` 56、`clinical_tasks` 10,431、`pulse_events` 22,102、`integrated_risk_reports` 641 等为 AI/Agent 日志/输出，**Dashboard 未映射** | `API_CONFIRMED`（路由与抽象）；真实 Provider `BLOCKED`；源→Dashboard `NOT_IMPLEMENTED` |
| 模型预测 | `lib/risk-view.ts` `model.prediction` 恒 null；`models/status` 映射 `realModelRunning/ready` | `score_records` 内模型字段：`temporal_risk_scanner` 293 条（`model_backend/model_available/model_path` 存在 293 条）、`weaning_assessment` 5,608 条（`risk_score/severity`）、`arc_risk` 10,311、`proactive_management` 4,841；`score_records` 仅 2026-03-25~31、298 患者 | `NOT_IMPLEMENTED`（Dashboard 预测）；源库仅片段 `REAL_CONFIRMED`，无完整特征/版本/性能/上线证据 |
| 实时推送 | `/api/realtime/stream` 真实模式 503 `realtime_not_configured`；仅 Demo SSE（`lib/realtime.ts`） | `bedside`/`deviceCap`/`deviceOnline`/`alert_records`/`nurse_reminders` 可作推送内容源，但无推送服务/接口 | `DEMO_ONLY`（SSE）；真实推送 `NOT_IMPLEMENTED`/`BLOCKED` |
| 设备高频采集 | 无映射 | `deviceCap` 14,796,259：`code/strVal/floatCount/type/dataType/unitCode/valid/status/deviceID/deptCode/deviceName/...`；未验证 `code` 全集与 Dashboard 指标对应 | `REAL_CONFIRMED`（源）；映射 `BLOCKED` |

---

## 12. 映射缺口与待确认清单（按优先级）

### P0（阻塞真实上线/数据正确性）
1. **`sepsis_clinical_observation` 集合缺失**：Java `clinical-data` 的源集合在 SmartCare/DataCenter 均不存在；需上游确认实际数据存储与写入链路，否则真实观测全为 `BLOCKED`。
2. **ICU-05 严格口径**：上游 quality 服务是否返回新透传字段（9 个）未验证；源表 `icu_monthly_summary` 仅 9/153 行有 `formal_*` 拆分，144 行分母口径不明、`pending_review_count` 仅 84/153 行、零分母显示 0% 8 行、脏 `dept_code` 57 行；且 `candidate_mode=active` 与 `denominator=formal_included_count` 的口径冲突需联调确认；无 `ruleVersion` 字段。
3. **患者当前在院权威口径**：SmartCare `patient.status=admitted` 124 vs DataCenter `zyzt=在科` 127（3 人差异）；`patient.status` 有拼写值；需确认前端/后端权威来源与差异处理。
4. **数据新鲜度**：SmartCare `bedside` 最新 2026-11-17、DataCenter 核心表止于 2026-11-16~18（审计日 2026-12-25，滞后约 38 天）；不能用于“当前实时/当日”。
5. **呼吸支持/升压药剂量/尿量完整时间窗**：SOFA 呼吸/循环/肾子项输入在 Dashboard 契约中缺失或无确定来源；不可默认 0/正常。

### P1（扩大真实覆盖）
6. **参数桥接**：SmartCare `bedside.param_*` 与 DataCenter 检验/血气 → `clinical-data.parameterCode` 的映射未实现；`param_TiWei`=体位不得误映射体温；`param_XiYangNongdu` 单位空；`param_score_gcs_obs` 结构待确认；`URINE_OUTPUT` 时间桶/单位待确认。
7. **检验/血气完整项目**：`VI_ICU_EXAM_ITEM_20261116` 2,417,367 行覆盖 5,482 人，但 Dashboard 只有 15 指标且不含 WBC/PCT/pH/PCO2 等；当前 `VI_ICU_EXAM_ITEM` 仅 8 天切片、129 人，不能替代全量；需扩契约与编码表。
8. **医嘱/执行/护理/置管/设备接入**：`drugExe` 2.34M、`ZYYZ` 8.56M、`HSZ_YYZXJL` 3.62M、`nurseRecords` 919k、`tubeExe` 76k、`deviceBind` 5,031 等无 Dashboard 接口/映射；`workspace-data.ts` 真实模式明确空；干预契约无字段映射。
9. **脓毒症/感染性休克结构化数据**：`diseaseDiagnosis` 517、`infectionShock` 97（陈旧）、`DanBZYujing` 28,488（6 天）、`infectionShockV2` 30；在院 0；无培养结果/感染事件/升压药执行；`sepsis-assessment` 无 SOFA/感染确诊；需上游补数据或扩接口。
10. **科室/医疗组字典**：DataCenter `KSXX`/`YLZ` 与 SmartCare 科室编码体系不一致（KSXX 11/1,360、YLZ 0/262）；`department` 1 条脏配置；需映射表。
11. **APACHE II**：仅 `score.apacheII` 历史录入（11,852 条、6,085 人；在院 19/124）与 `doctorQCIDetail.apacheScore>0` 4,118 条；Dashboard 无计算/接口/页面；需确定是否由统一规则源产出。
12. **Config/PR 隐私**：`patient.idCard/tel/address`、`VI_ICU_ZYBR.idcardno/tel/contactsPhone/address` 等明确不映射；上游 DTO 也不应返回；任何接口/日志需去标识化。

### P2（体验/运维）
13. **时间清洗**：`bedside` 未来 966 条、`nurseRecords` 未来 1 条、`VI_ICU_EXAM.collectTime` 2000 年异常值、`VI_ICU_ZYYZ` 18 行缺失等需统一清洗规则与计数。
14. **`patient-card` 风险标签/出入量/设备布尔值来源**：`vteRisk/pipeRisk/pressureDamageRisk/nutritionRisk/io*/ventilator/crrt/difficultAirway` 真实计算源未确认；`io*` 禁止把 24h 汇总拆造时序。
15. **AI/模型**：`score_records` 模型输出仅 7 天/298 人片段，`integrated_risk_reports` 641 条等为日志/聚合报告；无模型特征/版本/性能/上线证据；真实 Agent Provider 未配置；`model.prediction` 为 null。
16. **规则版本与统计时间范围**：源表 `icu_monthly_summary` 无 `ruleVersion`；`updated_at` 可作生成时间但不能替代规则版本；Dashboard 界面要求保留规则版本和统计时间范围，当前质量源需补字段。

---

## 13. 证据与文件索引

- 聚合证据：`C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`
  - `db-overview.json`（259+23 集合清单、字段、索引；含未脱敏样本，禁止外传）
  - `sc-metrics.json`、`sc-metrics2.json`、`dc-metrics.json`、`reconcile.json`、`extra.json`、`more.out`
  - 本轮补查脚本 `q9.js`（ICU-05 行级/零分母/formal_* 字段）、`q10.js`（formal_* 与 rawCandidate 拆分）、`q11.js`（`score_records` 类型/模型字段）
- 代码证据（只读）：`lib/adapters/index.ts`、`lib/adapters/mapping.ts`、`lib/types.ts`、`lib/identity.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/integration-status.ts`、`lib/workspace-data.ts`、`lib/department-stats.ts`、`lib/realtime.ts`、`lib/ai-provider.ts`、`lib/risk-view.ts`
- 既有文档：`docs/REAL_DATA_MAPPING.md`、`docs/JAVA_API.md`、`docs/CLINICAL_RULES.md`、`docs/CLINICAL_RULES_UNIFICATION.md`
- 同批报告：`docs/DATABASE_AUDIT_REPORT.md`、`docs/FEATURE_DATA_COVERAGE.md`、`docs/DATA_RECONCILIATION_REPORT.md`、`docs/MISSING_FEATURES.md`、`docs/IMPLEMENTATION_ROADMAP.md`

> 本报告所有源库数字均来自上述只读聚合结果；未推断/估算，未写数据库，未外传真实数据。
