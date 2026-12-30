# 真实数据映射、数据质量与联调状态

依据：dashboard 现有适配器（`lib/adapters/`、`lib/quality-adapter.ts`）与
上游仓库实际代码只读核对（`icu-sepsis-intelligence` Java、
`icu-quality-dashboard` Python、`patient_card` Java）。无证据一律标
**待确认**，不编造字段/集合/接口。**未接医院环境，真实联调未完成**；
本文「已使用」= 代码已映射并有契约 fixture 测试，不等于真实联通。

定版口径：`pending_review` 不进正式分母；缺失≠阴性/正常/0；
DEMO/REAL 严格隔离不回退；MongoDB（禁止 Prisma）；默认不启用 real；
不连生产。

## 1. 患者基本信息

### 1a. Java 后端（`CLINICAL_API_KIND=sepsis-java`，主路径）

来源：`GET /api/v1/patients?page&size`（Envelope `data={items,total,page,size}`），
DTO 见 `api/Views.java#patient`、领域 `domain/Domain.java#Patient`；
底层集合名待确认（`@Document` 未在 Patient 类标注，**待确认**）。

| 字段 | 类型 | 时间/单位 | 关联键 | 空值含义 | dashboard 使用 |
|---|---|---|---|---|---|
| `id` | string | — | 患者主键（路径参数） | 缺失=映射拒绝 | 已使用（外部 id，内部 id 派生） |
| `patientId` | string | — | 与 id 同源 | — | 未单独使用 |
| `encounterId` | string | — | 住院关联键 | 缺失=单 stay 归属 | 已使用（stay 区分；含特殊字符不可拆住院号） |
| `label` | string | — | — | 缺失显示「未命名」 | 已使用（姓名） |
| `bed` | string | — | 床位冲突校验 | 空=床号未知 | 已使用 |
| `department` | string | — | 科室范围由令牌/部署决定，无科室参数 | — | 未使用（仅展示待确认） |
| `admittedAt` | Instant 可 null | 入科时间 | — | null=入科时间未知（数据异常），不伪造、不算住院时长 | 已使用 |
| `simulated` | boolean | — | — | true=模拟数据 | 观测级已警告；患者级待确认 |
| `version/createdAt` | long/Instant | — | 乐观锁 | — | 未使用 |
| 年龄/性别/诊断/住院号/责任医生 | — | — | — | **DTO 不输出**（`birthDate` 为 `@JsonIgnore` 内部字段） | 显示未知，不编造 |

### 1b. patient_card（`CLINICAL_API_KIND=patient-card`，卡片路径）

来源：`GET /api/patients/dashboard/{deptCode}`，模型
`model/patient/Patient.java`（`@Document("patient")`，SmartCare Mongo）。

| 字段 | 类型 | 空值含义 | dashboard 使用 |
|---|---|---|---|
| `id` / `patientId` | string | 缺失=映射拒绝 | 已使用（患者/住院标识） |
| `hisPid` | string | HIS 患者标识 | 未使用（与 quality VI_ICU_ZYYZ.pid 关联待确认） |
| `mrn` | string（住院号） | 缺失显示未知 | 已使用 |
| `name` | string | 缺失「未命名」 | 已使用 |
| `gender`（Gender 枚举）/`birthday`（Date） | enum/Date | 缺失=性别未知/年龄 null（禁 0 岁、禁默认男） | 已使用 |
| `hisBed` | string | 空=床号未知 | 已使用 |
| `icuAdmissionTime` / `admissionTime` / `icuDischargeTime` / `dischargeTime` | Date | 入科缺失=未知不伪造 | 已使用 |
| `clinicalDiagnosis` / `admissionDiagnosis` | string | 空=诊断未知 | 已使用 |
| `bedDoctor` | string | 缺失显示未知 | 已使用（电话字段不展示） |
| `medicalGroup` | string | 缺失=null 不默认分组 | 已使用 |
| `deptCode` / `dept` | string | — | 未使用（路径参数决定范围） |
| `newAdmission/surgeryAdmission/transferIn` | boolean | — | 已使用（卡片标签 新/术/转） |
| `vteRisk/pipeRisk/pressureDamageRisk/nutritionRisk` | RiskAssessment{level,result,score} | 缺失=未分级 unknown | 已使用（标签 VTE/管/疮/养） |
| `ioInMl/ioOutMl/urineMl/ioBalanceMl/ioWindowStart/ioWindowEnd` | Integer/string（24h 出入量汇总，bedside+configLiquidBalance） | 缺失≠0 | **未使用**：出入量时序未接入，禁止把汇总拆造观测 |
| `ventilator/crrt/difficultAirway` | boolean | — | 未使用（待确认口径后接入） |
| `idCard/tel/contactsPhone/address` 等隐私字段 | string | — | **不映射不展示** |

### 1c. 本系统临床数据集契约（`CLINICAL_API_KIND=clinical`，默认）

`GET /api/clinical/dataset?deptCode=`，字段为 dashboard 契约
（`patients[].externalPatientId/mrn/name/age/sex/diagnosis/bedDoctor`、
`stays[].externalStayId/externalPatientId/bed/admitTime/dischargeTime`）；
**上游无此接口实现，属待对接契约**，不得声称已联通。

## 2. 生命体征与检验（时序观测）

来源：Java `GET /api/v1/patients/{id}/clinical-data?hours=72`，
DTO `api/Views.java#observation`，集合 `sepsis_clinical_observation`
（`@Document` 已证实）。

| 字段 | 类型 | 空值/异常含义 | dashboard 使用 |
|---|---|---|---|
| `parameterCode` | string | 未知编码剔除计数 `droppedUnknownCode` | 已使用（映射表见下） |
| `value` | Double 可 null | null/非有限=非法值剔除计数 | 已使用（标准化值 `value`） |
| `rawNumericValue/reportedNumericText/unitBasis/displayPrecision` | Double/string | 原始报告值 | 未使用（原始值以 value+unit 原文保留，见溯源） |
| `unit` | string | 空=按标准单位假设并计数 `assumedUnit`；未知单位剔除计数不猜 | 已使用（换算见下） |
| `eventTime` | Instant | 缺失/非法/1970 占位=剔除计数；晚于 asOf+5min=未来时间剔除 | 已使用（标准化 ISO `time` + 原文 `rawTime`） |
| `ingestTime/reportedAt/sampledAt` | Instant | 缺失=延迟未知（null，不按 0） | 已使用（`ingestTime`/`delayMinutes`，>360min 计 `delayedObservations`） |
| `sourceSystem/sourceRecordId/sourceParameterCode/measurementChannel` | string | 缺失=null 不编造 | 已使用（溯源保留；channel 未单独展示） |
| `qualityStatus` | valid/unverified/invalid | invalid=作废剔除；unverified/未知=待确认不参与评分 | 已使用 |
| `clinicalUse` | string | `context_only`=仅上下文不参与评分 | 已使用 |
| `encounterLinkStatus` | string | `unconfirmed`=住院归属待核对，待确认不参与评分 | 已使用 |
| `sourceResultStatus/qualityNote/timeBasis/ingestTimeBasis/text/simulated` | string/boolean | simulated=true 警告禁止当真实数据 | 部分使用（simulated 警告；其余未展示） |
| 关联键 | 路径患者 id（观测无 encounter 参数） | 多次入科时序归当前 stay，历史不串数据并警告 | 已使用 |

参数编码映射（`PARAMETER_CODE_MAP`）：HR/SBP(+IBP/NIBP)/DBP/MAP/RR/SPO2/
TEMP/GCS/LACTATE 已证实上游产生；CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/
FIO2 编码见于上游判定代码（DataQualityService/HourlyUrineAssessment 等），
clinical-data 是否实际返回**待确认**，返回即映射、缺失不补造。
DIAGNOSIS/VASOPRESSOR_ACTIVE/WEIGHT 等编码 dashboard 未映射（未知编码计数），
升压药剂量/感染事件接口不存在（见 JAVA_API.md）。

单位标准化（`convertUnit`，未知单位不猜）：肌酐 μmol/L÷88.4→mg/dL、
胆红素 μmol/L÷17.1→mg/dL、乳酸 mg/dL÷9.01→mmol/L、体温 °F→℃、
血压/PF kPa×7.50062→mmHg、FiO2/SpO2 分数×100→%、尿量 L/h×1000 与
ml（小时尿量，上游 HourlyUrineAssessment 按小时桶）→mL/h、
血小板 10^9/L 等→×10⁹/L、GCS score→分。原始值/单位保留
`rawValue/rawUnit`，与标准化值并存。超出生理合理范围剔除计数
（`droppedInvalidValue`），不静默当正常。

重复处理：同 stay+指标+时刻去重取最后一条并计数
`duplicateObservations`；数值/单位冲突另计 `conflictingDuplicates`
并警告（上游修正语义待确认）。

## 3. 医嘱执行

| 项 | 证据 | 状态 |
|---|---|---|
| quality 内部读 DataCenter `VI_ICU_ZYYZ`（字段 `pid`=hisPid、`orderTime`、`orderName` 已证实） | `icu-quality-dashboard/icu-quality-backend/db.py` | 内部数据源，未对 dashboard 暴露接口 |
| Java 后端医嘱/执行接口 | 无（JAVA_API.md 已核） | 未实现 |
| dashboard 干预契约 `interventions[]`（type/startTime/endTime/dose/doseUnit） | 本系统契约，clinical 模式 | 待对接；医嘱≠执行，剂量缺失=未知不按 0，未知剂量单位按未知 |
| 抗生素/培养/补液执行量 | quality Bundle 判定内部使用 | 待上游接口与执行口径确认（补液实际量 Java 线修复中） |

## 4. 护理记录

| 项 | 证据 | 状态 |
|---|---|---|
| SmartCare `bedside` 集合（`pid` str/ObjectId 双类型、`code` 如 param_TiWei、`strVal`、valid 标记） | quality `db.py` 内部使用 | 内部数据源，字段全集待确认 |
| `bGATemp` 血气（`code=param_bg_P/Fratio`、`eventExe.pid/startTime`） | quality `db.py` | 同上 |
| patient_card `nursingLevel/responsibleNurse` | Patient.java | 未映射（待确认展示口径） |
| dashboard 护理接口 | 无 | **未实现**，不编造集合/字段 |

## 5. 评估/预警/质控接口字段

- 脓毒症：`sepsis-assessment` 的 `screeningStatus`
  （unavailable/review_required/insufficient_data/not_triggered）、
  `qsofa` 可 null、`engine` 规则版本、`asOf`、`findings[]`、
  `missingFeatures[]` 已使用；无 SOFA、无感染确诊，GET 有落盘副作用。
- ICU-05 患者级：`icu05-bundle` 的 `status/statusLabel/ruleVersion/
  windows[].state/message` 已使用，三态保留。
- 预警：`alerts` 的 `id/patientId/encounterId/status/severity/kind/
  reason/patientLabel/bed/version/reviewedBy/reviewedAt` 已使用；
  处置 `POST /alerts/{id}/review`（DOCTOR+Idempotency-Key+expectedVersion）。
- 科室优先级/模型：`ward-priority`（asOf/ruleVersion/cases）、
  `models/status`（realModelRunning）已使用；模型恒未就绪标不可用。
- 质控正式统计：quality `GET /api/indicators/list?period&icu_unit`、
  `/{code}/detail?period&part&icu_unit&limit`、`/{code}/trend?year&icu_unit`
  服务端转发。**新透传契约**（quality 线新增，人工排除后严格口径）：
  `strictDenominator/formalCompleted/formalIncomplete/pendingReview/
  notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`。
  dashboard 对齐：`denominatorComplete=true` 且分项齐全自洽
  （formalCompleted+formalIncomplete+unknownCompletion=strictDenominator；
  完成状态未知进分母、不计完成、单列，待复核不进分母）时展示严格完成率，
  pending 单列；分母 0 不可评估；分项不全/缺失/不一致抑制并说明，
  不对上游二次计算临床判定。旧响应无透传字段时回退分项区隔逻辑
  （candidate_mode 等），不足同样抑制。trend 仅 months/values 比率时
  不展示比率（无分项计数）。

## 6. 数据质量机制

`lib/data-quality.ts` 检查函数 + `GET /api/data-quality` + 总览页状态条：

| 检查 | 口径 |
|---|---|
| 字段完整性 | 在科患者年龄/性别/入科时间/诊断/床号缺失逐项计数 |
| 核心指标覆盖 | 心率/MAP/呼吸/SpO₂/体温缺项计数（缺失不算正常） |
| 数据时效 | 每患者每指标最新观测距 asOf 超阈值计陈旧（与引擎 STALE_HOURS 同口径：生命体征 2h/GCS 4h/乳酸 8h/PF 12h/检验 24h，展示口径待现场确认） |
| 异常值 | 最新值超参考范围计数（数据提示，非临床判定） |
| 重复 | 同住院同指标同时刻重复计数（映射层冲突重复另计） |
| 患者关联 | 住院无患者/观测无住院/干预无住院计数，关联失败为 fail |
| 映射剔除/降级 | 未知编码/单位/非法值/非法与未来时间/作废/待确认/关联失败/冲突重复/入库延迟/单位假设逐项计数 |

状态：演示 `demo`（标 DEMO 自检）；真实无在科患者 `no_data`
（明确不造数、不回退演示）；有问题 `degraded`；无问题 `ok`
（不等于临床正常）。真实未配置/不可用时 API 返回 503 + 联调状态，
零演示数据泄漏。

## 7. 逐域联调状态

注册表 `lib/integration-status.ts`，`GET /api/datasource` 与
`GET /api/data-quality` 返回逐项状态，总览页展示。状态判定：
演示全标 DEMO；真实未配置/探活失败=服务不可用；已配置未探活=
代码完成未联通；探活实际成功才标已连接（待医院环境验收），
部分实现域标部分数据缺失；未实现域恒未实现。
**当前无医院环境，以下真实状态均为未联通/未配置，不得声称真实联通
或一致性验证。**

| 域 | 上游/接口 | 实现程度 | 当前真实状态 |
|---|---|---|---|
| 患者列表 | Java patients 分页 / patient_card dashboard | 已实现 | 代码完成，未真实联通 |
| 患者详情 | 列表+clinical-data+评估装配 | 部分（无单患者接口、历史住院不可指定） | 代码完成，未真实联通 |
| 生命体征 | Java clinical-data | 已实现 | 代码完成，未真实联通 |
| 检验趋势 | Java clinical-data（乳酸为主，其余编码待确认） | 部分 | 代码完成，未真实联通 |
| 出入量 | 仅尿量编码可能返回；patient_card io* 汇总未接入 | 部分 | 代码完成，未真实联通 |
| 器官评估 | 本地 SOFA 参考（无自动评分接口） | 部分 | 代码完成，未真实联通 |
| ICU-05 Bundle（患者级） | Java icu05-bundle | 已实现 | 代码完成，未真实联通 |
| 脓毒症评估 | Java sepsis-assessment | 已实现 | 代码完成，未真实联通 |
| 风险预警 | Java alerts/review/ward-priority/models | 已实现 | 代码完成，未真实联通 |
| 质控统计 | quality indicators 三接口（新透传对齐） | 已实现 | 代码完成，未真实联通 |
| 时间轴/回放 | 时序+预警本地装配（72h 窗口） | 部分 | 代码完成，未真实联通 |
| 医嘱执行 | 无已证实接口 | 未实现 | 未实现 |
| 护理记录 | 无已证实接口 | 未实现 | 未实现 |

## 8. 待确认清单（阻塞）

1. Java 后端地址与 DOCTOR 角色令牌来源（预警处置必需）。
2. 科室范围口径（令牌/部署决定，服务端无科室参数）与令牌权限实测。
3. quality 服务地址、统计周期/icu_unit 口径、新透传字段实际返回形状验收。
4. MongoDB 只读/读写实例与分库（演示/真实）配置。
5. 字段确认：Java 患者年龄/性别/诊断补齐、clinical-data 检验编码全集
   （CREA/TBIL/PLT/URINE_OUTPUT/FIO2 是否返回）、升压药剂量与感染事件时序、
   patient_card io* 出入量口径、医嘱执行与护理记录接口。
6. 评估 GET（sepsis-assessment/icu05-bundle）落盘副作用调用口径。
7. 时效阈值、重复冲突取舍、入库延迟阈值现场确认。
