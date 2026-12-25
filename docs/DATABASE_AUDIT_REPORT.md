# ICU Clinical Dashboard 数据库只读审计报告

- 审计日期：2026-12-25（UTC）
- 审计对象：本地 MongoDB `127.0.0.1:27017` 的 `SmartCare` 与 `DataCenter` 两个数据库；`D:\icu-clinical-dashboard` 代码（只读）
- 连接来源：复用 `icu-open-api` 本地配置 `backend/src/main/resources/application.yml`（本地无认证实例；未改任何配置）
- 审计方式：Node.js `mongodb` driver + 只读 `find` / `aggregate` / `countDocuments` / `indexes` / `listCollections`；**全程无 insert/update/delete/drop/create/rename/建索引**
- 脱敏声明：本报告及同批 6 份报告只包含聚合数字、字段名、编码、科室编码/名称与通用临床项目名；**不含**任何真实患者姓名、身份证号、手机号、住院号、床位责任人姓名、样本原文中的个人标识。文中所有样例均已弃用原始值。

> 核心结论：`SmartCare` 与 `DataCenter` 确实存在大量真实临床数据（合计 259 + 23 个集合，`bedside` 6,254 万条、`ZYYZ` 856 万条、`EXAM_ITEM_20261116` 242 万条等），且两个库的患者主索引可高比例关联（DataCenter→SmartCare 96.73%，SmartCare→DataCenter 100%）。但 **Dashboard 真实模式不直连这两个库**，而是经 HTTP 适配器访问 Java 脓毒症后端、patient-card、quality 与 agent 服务；其中 Java `clinical-data` 的源集合 `sepsis_clinical_observation` 在 SmartCare/DataCenter 中**不存在**，真实环境变量未配置，因此本批报告把“源库数据存在”（REAL_CONFIRMED）与“Dashboard 真实链路可用”（多数为 BLOCKED/NOT_IMPLEMENTED）严格分开。

## 1. 审计范围、方法与限制

### 1.1 范围

| 对象 | 内容 | 核验方法 |
|---|---|---|
| `SmartCare` | 259 个集合：全量集合名、文档数（`countDocuments`）、抽样字段类型/字段名、索引、日期字段、最新样本字段 | 只读；对 10 万级以上集合使用 `$group` 聚合，`maxTimeMS=300000ms` |
| `DataCenter` | 23 个集合（全部普通集合，无 view）：结构、文档数、时间范围、关键业务项计数 | 只读；同上 |
| Dashboard 代码 | 13 个页面路由、17 个 API 路由、`lib/adapters`、`lib/quality-adapter.ts`、`lib/icu05-denominator.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/realtime.ts`、`lib/ai-provider.ts`、`lib/workspace-data.ts` 等 | 只读代码检查与既有 `docs/REAL_DATA_MAPPING.md` 对照；未修改代码；未运行 `npm test` |

### 1.2 明确不做的事

- 未扫描除 `SmartCare`、`DataCenter` 外的任何数据库（未查看其他库、未查看 admin/config/local 的业务内容）。
- 未写入任何数据库，未创建/删除集合或索引。
- 未探测外部网络服务，未把真实数据发送到任何外部系统或 GitHub。
- 不根据集合名推断业务含义；所有业务含义均以字段结构、聚合结果、编码分布与 Dashboard 代码规则交叉确认。

### 1.3 时间基准与口径说明

- 审计时刻为 **2026-12-25**；源库各集合数据截止时间不一致（见 4.6 数据新鲜度），其中 `patient.bedTime` 最新到 `2026-12-25T08:28Z`，而 `bedside` 最新 `2026-11-17T23:00Z`、`drugExe` 最新 `2026-11-24T07:34Z`、`VI_ICU_ZYYZ` 最新 `2026-11-16T19:19Z`。
- 所有时间为库内 `Date` 按 UTC 展示；未做本地时区换算。
- 比例均写明分子/分母/计算方法；分母为 0 或分项不完整时**不显示为 0%**，而是写“不可评估/抑制”。
- ICU-05 相关结论严格遵循：`pending_review` 不进正式分母、单独统计；不可评估/缺失数据单独统计；原始分母与正式分母区分。

## 2. 数据库与集合总览

### 2.1 两库规模

| 数据库 | 集合数 | 非空集合 | 空集合 | 最大集合（文档数） | 说明 |
|---|---:|---:|---:|---|---|
| `SmartCare` | 259 | 199 | 60 | `bedside` 62,544,156；`deviceCap` 14,796,259；`score` 4,464,341；`nurseOrderExe` 4,041,651；`drugExe` 2,343,852 | HIS/重症临床工作站数据：患者主档、床旁记录、评分、医嘱执行、护理、设备采集、质控汇总 |
| `DataCenter` | 23 | 22 | 1（`VI_ICU_BLOOD_SUPPLY`=0） | `VI_ICU_ZYYZ` 8,562,033；`VI_ICU_HSZ_YYZXJL` 3,619,551；`VI_ICU_EXAM_ITEM_20261116` 2,417,367；`VI_ICU_EXAM` 732,566 | 数据中台同步的住院、医嘱、检查检验、报告、手术操作、护理执行、医院级质量汇总 |

### 2.2 `SmartCare` 关键集合清单（有真实业务记录）

| 集合 | 文档数 | 关键字段（抽样字段名） | 业务含义核验结论 | 标记 |
|---|---:|---|---|---|
| `patient` | 29,467 | `_id,hisPid,mrn,name,gender,birthday,deptCode,hisBed,status,admissionTime,icuAdmissionTime,icuDischargeTime,dischargeTime,admissionDiagnosis,clinicalDiagnosis,medicalGroup,bedDoctor,idCard,tel` | 患者主档；`_id` 为 24 位 hex，`hisPid`/`mrn` 全为纯数字；`status` 含 admitted/discharged/invalid 等 7 种 | REAL_CONFIRMED |
| `bedside` | 62,544,156 | `pid,code,time,strVal,dataType,valid,captureType,fVal,deviceId,editTime` | 床旁/护理观察时序（体征、呼吸机、瞳孔、出入量、GCS、监测参数等）；`code` 有 1,559 种，Top 为 `param_HR`/`param_spo2`/`param_resp`/`param_nibp_*` | REAL_CONFIRMED |
| `deviceCap` | 14,796,259 | `code,time,editTime,name,strVal,floatCount,type,deptCode,deviceID` | 监护设备采集参数时序（高频设备数据）；索引含 `time+deptCode+deviceID` 等 | REAL_CONFIRMED |
| `score` | 4,464,341 | `pid,time,scoreType,total,valid,<scoreType 子对象>` | 各类临床评分记录；`scoreType` 含 `gcsScore`、`rass`、`bradenScore`、`painScore`、`apacheII`、`sofa` 等，另有 230 万余条 `scoreType` 为空/缺失 | REAL_CONFIRMED |
| `score_records` | 34,688 | `patient_id,score_type,bundle_type,status,qsofa,sofa_score,bundle_elements,compliant_1h,calc_time` | 规则/AI 结构化评分与脓毒症 Hour-1 Bundle 跟踪输出；**时间只覆盖 2026-03-25~2026-03-31** | REAL_CONFIRMED（区间受限） |
| `drugExe` | 2,343,852 | `pid,mrn,ordersIDFull,status,orderTime,startTime,endTime,methodCode,drugList` | 医嘱执行/给药执行记录；`status`：finished/invalid/ready/working/paused | REAL_CONFIRMED |
| `nurseRecords` | 919,337 | `pid,name,desc,time,template,valid` | 护理记录（生命体征/护理措施文本、模板） | REAL_CONFIRMED |
| `nurseOrder` / `nurseOrderExe` | 357,170 / 4,041,651 | `pid,nursePlanId,nurseMeasure,planStartTime,startTime,status` | 护理医嘱及其执行记录 | REAL_CONFIRMED |
| `nurse_reminders` | 220,900 | `patient_id,code,rule_id,severity,due_at,active` | 护理提醒（`NURSE_TURNING_HIGH`、`NURSE_GCS`、`NURSE_PAIN`、`NURSE_BRADEN` 等规则） | REAL_CONFIRMED |
| `bGATemp` | 111,021 | `mrn,deptCode,eventExe,bedsides,status,inputTime` | 血气分析事件结果（含 `eventExe` 内项目与 `bedsides` 数组；**无顶层 pid**，仅 mrn 关联） | REAL_CONFIRMED |
| `bloodSugar` | 302,865 | `pid,time,result,specimenSource,examiner,valid` | 床旁血糖检验结果 | REAL_CONFIRMED |
| `tubeExe` | 76,428 | `pid,name,type,body,validDateStr,tubeLocation,startTime` | 置管/导管记录（气管插管、中心静脉导管、尿管、透析管、PICC、ECMO 等） | REAL_CONFIRMED |
| `deviceBind` | 5,031 | `pid,bed,deviceID,onlineID,type,model,deviceName,bindTime,unBindTime` | 设备绑定：`vent` 4,780、`monitor` 250、`crrt` 1 | REAL_CONFIRMED |
| `deviceOnline` | 364 | `deviceID,lastBed,curBed,unMountBedTime,dataStopTime,dataStartTime,isDataRev` | 设备在线/床位状态快照 | REAL_CONFIRMED |
| `diseaseDiagnosis` | 517 | `pid,mrn,propertyType,diagnosisTime,valid` | 诊断事件（`shockDiagnosis` 300、`septicShock` 171、`sepsisShock` 30 等）；**最新到 2026-08-25** | REAL_CONFIRMED |
| `infectionShock` / `infectionShockV2` | 97 / 30 | `pid,show,h3Over,group1H,group3H,group6H,diagnosisTime` | 感染性休克相关事件；`infectionShock` 仅 2023-11-20~2024-09-08，V2 仅 30 条 | REAL_CONFIRMED（陈旧/稀疏） |
| `alert_records` | 8,268 | `rule_id,name,alert_type,severity,patient_id,bed,dept,deptCode,source_time,created_at,is_active` | 预警/告警记录；64 种 `alert_type`，2026-11-10~2026-12-06 | REAL_CONFIRMED |
| `conventionalWarnRecord` | 8,723 | `deptCode,pid,time,paramCode,paramValue,warnContent` | 常规阈值预警 | REAL_CONFIRMED |
| `DanBZYujing` | 28,488 | `pid,code,name,time,fGailv` | 脓毒症/急性肾损伤/万古霉素/心梗四类预警；**仅 2023-10-18~2023-10-23** | REAL_CONFIRMED（仅 6 天） |
| `criticalValue` | 14,285 | `pid,lisItem,value,publishTime,handleTime,status` | 检验危急值 | REAL_CONFIRMED |
| `icu_monthly_summary` | 1,151 | `dept_code,indicator,period,denominator,numerator,value,value_type,data_available,pending_review_count,candidate_den,...` | 科室/全院月度 ICU 质量指标汇总；`ICU-00`~`ICU-19`、`CAUTI`，2025-01~2026-12；含 ICU-05 的 1h/3h/6h | REAL_CONFIRMED |
| `icu_indicator_detail_cache` | 1,547 | `code,dept_code,part,period,count,patients,updated_at` | 质量指标明细缓存（计数/人数） | REAL_CONFIRMED |
| `bundle_compliance_daily` | 10 | `date,dept,deptCode,bundles,overall_score` | 质控 Bundle 日汇总（`abcdef/vap/clabsi/cauti` 等，非脓毒症 ICU-05）；2026-06-22~2026-12-06 | REAL_CONFIRMED（稀疏） |
| `configBed` | 161 | `deptCode,showName,hisName,centralName` | 床位字典；**无 status/patientId 等占用状态字段**；161 床唯一位于 11 个科室 | REAL_CONFIRMED |
| `configScore` | 112 | `deptCode,scoreType,scoreContList,scoreName` | 评分配置 | REAL_CONFIRMED |
| `configQualityControl` | 12 | `deptCode,qualityDetailList,shouZhi,...` | 质控配置 | REAL_CONFIRMED |
| `department` | 12 | `code,name,hospitalName` | 科室字典；含 1 条占位脏数据 code=`配置时认真选择正确的科室` | REAL_CONFIRMED |
| `ai_monitor_logs` | 61,262 | `module,model,input_hash,output_hash,latency_ms,success` | AI 调用日志（无患者主档直接字段） | REAL_CONFIRMED |
| `llm_call_logs` | 2,880 | `cache_key,model,status,cache_hit,duration_ms` | LLM 调用日志 | REAL_CONFIRMED |
| `integrated_risk_reports` | 641 | `patient_id,risk_level,summary,causal_chain` | 综合风险报告输出 | REAL_CONFIRMED |
| `pulse_events` | 22,102 | `patient_id,headline,action_hint,tone` | 动态事件/提示 | REAL_CONFIRMED |

### 2.3 `DataCenter` 全部 23 个集合

| 集合 | 文档数 | 关键字段 | 业务含义核验结论 | 标记 |
|---|---:|---|---|---|
| `VI_ICU_ZYBR` | 25,265 | `pid,mrn,name,gender,dob,age,deptCode,dept,bed,zyzt,doctor,weight,height,ruYuanDiagnose,diagnose,ruYuanDiagnoseCode,inPatientTime,admitTime,dischargeTime` | 住院/入科患者信息；`zyzt`：出科 25,138、在科 127；`pid`=SmartCare `hisPid`（5,000 条配对样本 100% 一致） | REAL_CONFIRMED |
| `VI_ICU_ZYYZ` | 8,562,033 | `pid,mrn,orderID,orderName,orderType,orderTime,planTime,reviewTime,stopTime,status,orderYaoCode,dose,exeMethod,orderDoctor` | 医嘱主表（临时/长期）；2020-10-14~2026-11-16 | REAL_CONFIRMED |
| `VI_ICU_EXAM` | 732,566 | `hisPid,dataId,code,name,collectTime,authTime,reportID,status,orderDeptCode` | 检查/检验申请及报告头 | REAL_CONFIRMED |
| `VI_ICU_EXAM_ITEM` | 55,471 | `hisPid,examID,testItemID,itemCode,itemName,result,unit,printRange,authTime` | 检验明细（当前切片）；**仅 2026-11-09~2026-11-16** | REAL_CONFIRMED（8 天切片） |
| `VI_ICU_EXAM_ITEM_20261116` | 2,417,367 | 同上 | 检验明细历史/备份；2026-03-17~2026-11-16；含血气、生化、血常规等 | REAL_CONFIRMED |
| `VI_ICU_REPORT` | 173,381 | `pid,patName,examName,conclusion,examTime,reportTime` | 检查报告（CT/超声/胸片/心电图等）；`conclusion` 有值 133,149 | REAL_CONFIRMED |
| `VI_ICU_PATOPER` | 5,448 | `pid,mrn,operId,operName,operStartTime,operEndTime,doctor,doctorID` | 手术/操作记录；2023-01 起有完整起止时间，最早开始时间到 2006 年 | REAL_CONFIRMED |
| `VI_ICU_HSZ_YYZXJL` | 3,619,551 | `pid,mrn,orderID,planTime,exeTime,checkTime,status,note` | 护理/医嘱执行记录（含执行状态、备注）；2023-05-31~2026-11-18 | REAL_CONFIRMED |
| `VI_ICU_QUALITY` | 66 | `indicatorCode,indicator,indicatorType,year,month,indicatorData` | **仅 2 个医院级指标**：`同期医院收治患者总数`（37 行）、`同期医院患者收治总床日数`（29 行），2023~2026；**无 ICU-05/ICU 专项指标** | REAL_CONFIRMED（范围极窄） |
| `VI_ICU_QUALITY1` | 13 | `year,month,indicator,indicatorCode,indicatorData,indicatorType,deptCode` | 仍为上述 2 个医院级指标（13 行） | REAL_CONFIRMED（范围极窄） |
| `VI_ICU_ICD` | 46,590 | `icdCode,icdName` | ICD 编码字典；按编码/名称关键词匹配脓毒症/感染性休克/败血症相关 121 条（含前导空格，可能低估） | REAL_CONFIRMED |
| `VI_ICU_KSXX` | 1,360 | `deptCode,deptName,type,valid` | 全院科室字典；仅 11 行能匹配 SmartCare 11 个 ICU 科室 code | REAL_CONFIRMED（code 体系不完全一致） |
| `VI_ICU_YLZ` | 262 | `deptCode,deptName,groupName,doctorName,groupId,status` | 医疗组字典；**deptCode 与 SmartCare ICU 科室 code 零匹配** | REAL_CONFIRMED（code 体系不一致） |
| `VI_ICU_ICD` 之外辅助表 | `VI_ICU_YPXX` 6,825、`VI_ICU_YWYF` 75、`VI_ICU_YYPC` 35、`VI_ICU_ZGXX` 2,781、`VI_ICU_EXAM22` 515、`VI_ICU_EXAM_bk` 1,436 | 药品/药物用法/频次/职工/检查备份等 | 字典/辅助表 | REAL_CONFIRMED / SCHEMA_CONFIRMED（按表） |
| `INTERNAL_CONFIG` / `padInfoConfig` / `ydy_heartbeat` | 1 / 1 / 1 | 枚举配置、平板床位配置、同步心跳 | 配置/同步元数据；不构成业务数据覆盖 | SCHEMA_CONFIRMED |
| `VI_ICU_BLOOD_SUPPLY` | 0 | — | 空集合 | SCHEMA_CONFIRMED（空） |

### 2.4 集合层面关键缺口（先给结论）

1. **SmartCare 中不存在 `sepsis_clinical_observation` 集合**（逐集合名核对 259 个集合）。而 `docs/REAL_DATA_MAPPING.md` 声明 Java 脓毒症后端 `clinical-data` 来源于该集合。因此在本次审计范围内，**无法证明 Dashboard 72h 实时临床时序（vitals/labs）真实链路可读**。
2. **DataCenter 没有任何生命体征/监护仪波形/设备采集集合**；监护数据只在 SmartCare（`bedside`、`deviceCap`、`deviceBind`、`deviceOnline`）。
3. **DataCenter 的质量表只有医院级 2 个指标**，不包含 ICU-05 或 ICU 专科质量指标；ICU 质量数据只在 SmartCare（`icu_monthly_summary` 等）。
4. **DataCenter 没有脓毒症 Hour-1 Bundle/感染性休克事件表**；相关事件只在 SmartCare（`score_records`、`diseaseDiagnosis`、`infectionShock*`、`alert_records`）。

## 3. 关键字段覆盖率与取值核验

### 3.1 `patient` 主档

- 文档数 29,467；`hisPid` 纯数字 29,467/29,467（100%）；`mrn` 纯数字 29,467/29,467（100%）；`_id` 全为唯一 24 位 hex（29,467/29,467）。
- `status`：`discharged` 24,232（82.23%）；`invalid` 5,085（17.26%）；`admitted` 124（0.42%）；`wait_discharged` 21（0.07%）；`wait_admitted` 3（0.01%）；`invaild` 1（拼写异常）；`valid` 1。合计 29,467。
- 全量字段有值率（分子/分母=29,467，按字段为非空字符串/Date）：

| 字段 | 有值数 | 比例 | 字段 | 有值数 | 比例 |
|---|---:|---:|---|---:|---:|
| `hisPid`/`mrn`/`name`/`gender` | 29,467 | 100.00% | `bedDoctor` | 29,238 | 99.22% |
| `admissionTime` | 29,467 | 100.00% | `admissionDiagnosis` | 29,286 | 99.39% |
| `icuAdmissionTime` | 29,467 | 100.00% | `clinicalDiagnosis` | 29,286 | 99.39% |
| `icuDischargeTime` | 25,425 | 86.28% | `birthday`（Date） | 29,463 | 99.99% |
| `dischargeTime` | 822 | 2.79% | `idCard` | 29,415 | 99.82% |
| `deathTime` | 879 | 2.98% | `tel` | 27,761 | 94.21% |
| `medicalGroup` | 6,229 | 21.14% | `hisBed` | 29,467 | 100.00% |

- 在院 124 人字段有值率：`medicalGroup` 124/124、`bedDoctor` 124/124、`hisBed` 124/124、`birthday` 124/124、`gender` 124/124、`admissionType` 124/124、`hisAdmissionTime` 124/124、`icuAdmissionTime` 124/124、`admissionDiagnosis` 123/124（99.19%）、`clinicalDiagnosis` 123/124（99.19%）。
- 时间范围：`admissionTime` 2020-10-14~2026-11-16；`icuDischargeTime` 最大 2026-11-16；`bedTime` 快照为 2026-12-25T08:28Z。

### 3.2 `bedside` 生命体征/床旁记录

- 总量 62,544,156；覆盖 24,340 个不同 `pid`，其中 24,325 个能匹配 `patient._id`（99.94%），15 个孤儿 pid（0.06%）。
- `valid` 分布：`true` 61,560,657（**98.43%**）；`false` 702,997（1.12%）；`null` 280,502（0.45%）。计算口径：分子/62,544,156。
- 时间范围：最早 2001-01-13T23:00Z，最晚 2030-11-03T23:00Z；晚于审计时刻 2026-12-25 的记录 **966 条**；晚于 2026-11-18 的 1,047 条只涉及 6 个患者（均为 `discharged`），内容为 `param_in_day`/`param_out_day` 等日汇总及少量 2026-12-18 记录。最新有效密集数据截止 **2026-11-17T23:00Z**。
- 全局 Top code（按文档数）：`param_HR` 2,444,796；`param_spo2` 2,442,088；`param_resp` 2,437,793；`param_nibp_s` 2,186,633；`param_nibp_d` 2,182,864；`param_PR` 2,112,586；`param_nibp_m` 1,985,860；`param_XiYangTuJing` 1,825,070；`param_床头抬高30°~45°` 1,723,411；`param_Yishi` 1,561,821；`param_YaoYeti_in_hour` 1,539,526；`param_左瞳孔/光反射` 1,109,705；`param_右瞳孔/光反射` 1,109,589；`param_score_gcs_obs` 1,076,637；`param_TiWei` 967,309；`param_FiO2` 945,813；`param_HuXiMoShi` 940,600；`param_vent_peep` 756,836；`param_vent_vt` 732,279；`param_T` 709,231。共 1,559 种 code。
- 在院 124 人床旁数据：124/124 有记录（窗口 2026-11-10~2026-11-18 内平均 3,034.5 条/人，最少 74，最多 12,154；平均 54.3 种 code/人）；21 个关键 code 的在院覆盖与记录数见 `DATABASE_FIELD_MAPPING.md` 第 2.2 节。

### 3.3 `score` 评分数

- 总量 4,464,341；覆盖 24,215 个 `pid`（匹配 `patient._id` 24,210，99.98%）；时间范围 2023-07-09~2026-12-10。
- 按 `scoreType`：为空/缺失 2,306,895（51.67%）；`gcsScore` valid 1,071,530（24.00%）；`painScore` 206,646（4.63%）；`rass` 149,810（3.36%）；`toleranceScoreV2` 121,377；`patientFallDangerFactor` 107,698；`bradenScore` 95,470（2.14%）；`pipeRiskMonitorScore` 76,203；`earlyWarningScore` 23,036；`apacheII` valid 11,852（0.27%）；`nutritionalRisk` 6,299；`sofa` valid 1,597（0.04%）；`deliriumScore` 47,410 等。
- 结构与子项：`apacheII` 文档内嵌 `{totalScore,scoreDate,editDate,isValidate,gcs,hr,temp,bp,k,na,ph,rr,wbc,yaji,age}`，`total` 0~47 全为数值（11,852/11,852）；`sofa` 内嵌 `{totalScore,scoreDate,huXi,plt,tbil,xunHuan,cr,gcs,startTime,endTime}`，`total` 0~22，数值 1,583/1,597（99.12%，14 条非数值/缺失）。
- 在院 124 人覆盖：任意评分 124/124；`gcsScore` 66/124（53.23%，22,984 条床旁 GCS 记录来自 `bedside` 的 `param_score_gcs_obs` 也为 66/124）；`apacheII` 19/124（15.32%，21 条）；`sofa` 仅 1/124（0.81%，1 条）。
- `doctorQCIDetail.apacheScore > 0` 4,118 条（质控明细中的 APACHE 分值；非结构化评分主表，未逐患者去重）。

### 3.4 `score_records`（规则/Bundle 输出）

- 34,688 条；时间范围 2026-03-25T10:42Z~2026-03-31T01:01Z；覆盖 298 个 `patient_id`（匹配 `patient` 296 个，99.33%）。
- `score_type` Top：`arc_risk` 10,311；`antimicrobial_pk` 5,881；`weaning_assessment` 5,608；`proactive_management`（含 active/monitoring）4,841；`nursing_workload_prediction` 3,501；`nursing_note_signal_analysis` 3,000；`sepsis_bundle_tracker`（bundle=`sepsis_hour1_bundle`）**542**；`nursing_workload_department_summary` 330；`temporal_risk_scanner` 293；`imaging_report_signal_analysis` 290。
- 542 条 `sepsis_hour1_bundle` 作为 **ICU-05 相关患者级记录** 的现状：
  - 覆盖 211 个患者；`status`：`overdue_3h` 526、`overdue_1h` 10、`pending` 6；`compliant_1h`：false 536、null 6、**true 0**（0/542，0.00%）。
  - `bundle_elements` 中 4 个元素：`first_antibiotic`/`lactate_measured`/`blood_culture` 的 `completed` 均为 **0/542**；`fluid_resuscitation` 均为 `not_applicable` 542/542。即该表记录了候选/计时状态，但**没有可用完成明细**。
  - 无任何 `status='pending_review'` 记录（0/34,688）；“pending”6 条是 Bundle 超时状态，不等同于 `pending_review` 人工审核状态。

### 3.5 医嘱执行、护理与设备数据

- `drugExe` 2,343,852；`pid` 17,864 个（匹配 17,856，99.96%）；范围 2023-01-31~2026-11-24；状态：finished 2,089,489（89.15%）、invalid 163,352（6.97%）、ready 75,869（3.24%）、working 13,183（0.56%）、paused 1,959（0.08%）。
- `nurseRecords` 919,337；`pid` 24,218（匹配 24,203，99.94%）；范围 2001-07-20~2027-01-02（1 条晚于审计时刻）；`template` 有值 43,526，其中 null 875,811；常见模板含 VTE、血气、CRRT上机（359）、气管插管（386）、纤支镜检查（514）。
- `nurse_reminders` 220,900；`patient_id` 覆盖 124/124 在院患者（10,801 条）；`due_at` 范围 2024-12-28~2026-12-05；规则含 NURSE_TURNING_HIGH、NURSE_GCS、NURSE_PAIN、NURSE_BRADEN、NURSE_RASS、NURSE_CAM_ICU、NURSE_DELIRIUM 等。
- `tubeExe` 76,428；12,987 个 `pid`（匹配 12,981，99.95%）；范围 2018-12-14~2026-11-16；类型（按记录数）：尿管 13,124、动脉导管 7,205、留置针 6,417、气管插管 6,040、胃管 5,982、中心静脉导管 4,220（另有 type=中心静脉导管/name=中心静脉管 1,568）、气切套管 1,280、透析管 1,168、PICC管 1,016、ECMO 164 等。
- `deviceBind` 5,031：vent 4,780、monitor 250、crrt 1；覆盖 4,009 个 `pid`（匹配 4,005，99.90%）；在院患者 53/124（42.74%）有设备绑定。
- `deviceCap` 14,796,259：设备采集参数；字段 `code/time/name/strVal/type/deviceID/deptCode`；本次未做逐患者映射（仅核验存在与索引）。
- `bGATemp` 111,021：`mrn` 去重 6,867，匹配 `patient.mrn` 6,856（99.84%）；在院 57/124（45.97%）有记录（1,713 条）；范围 2023-08-29~2026-11-16。
- 血气样本与 DataCenter 对齐：5 对 `bGATemp.inputTime` 与 `VI_ICU_EXAM.authTime` 的差值均在 -85 秒~+7 秒内（采样分钟级四舍五入），说明两库来自同一 LIS 血气事件。

### 3.6 DataCenter 关键集合覆盖率

- `VI_ICU_ZYBR`：25,265 行；`pid` 去重 25,263；`mrn` 去重 25,263；`zyzt` 在科 127（0.50%）、出科 25,138（99.50%）；127 名在科患者全部有 `bed` 与 `deptCode`（127/127），分布于 11 个科室；`inPatientTime` 2020-10-14~2026-11-16；`dischargeTime` 为空 107 行。2 组 `mrn` 各 2 行完全重复（4 行）。
- `VI_ICU_ZYYZ`：8,562,033 行；`pid` 去重 25,083；`orderType`：临时 6,856,900（80.09%）、长期 1,705,115（19.91%）、null 18；`status`：已执行 7,056,611（82.42%）、已停止 1,367,577（15.97%）、已取消 132,290（1.54%）、待审 5,307、审核 230、null 18；字段有值：`orderTime` 8,562,015（99.9998%）、`planTime` 8,561,508（99.99%）、`reviewTime` 8,533,886（99.67%）、`stopTime` 2,382,590（27.83%）、`exeMethod` 2,657,306（31.04%）、`orderDoctor` 8,232,420（96.15%）；时间范围 2020-10-14~2026-11-16。
- `VI_ICU_EXAM`：732,566 行；`hisPid` 去重 21,396，全部匹配 SmartCare `hisPid`；`authTime` 2024-06-19~2026-11-16；`collectTime` 最小 2000-01-09（异常早于申请时间，需清洗）；Top 项目：血气分析 35,847、JN_重症血气 31,815、血图分析1 26,095、重症血气 18,102、降钙素原检测 17,976、血图分析1(Sysmex) 16,130、两对半定量 14,805 等。
- `VI_ICU_EXAM_ITEM`：55,471 行；`hisPid` 去重 129（100% 匹配）；时间范围仅 2026-11-09~2026-11-16（8 天）；项目行数 PH 901、PO2 901、PCO2 901、HCT 900、CA++ 899、CL- 897、LAC 885、K+ 870、NA+ 869 等；乳酸（LAC/乳酸）1,007 行。
- `VI_ICU_EXAM_ITEM_20261116`：2,417,367 行；2026-03-17~2026-11-16；按 `itemName` 正则（乳酸|LAC / 肌酐|CREA / 胆红素|TBIL / 血小板|PLT / 白细胞|WBC / 降钙素原|PCT / P/F|氧合指数 / PH）统计行数：乳酸 40,940、肌酐 26,485、胆红素 39,472、血小板 98,497、白细胞 28,038、降钙素原 7,136、P/F 或氧合指数 24,071、PH 32,177；乳酸涉及 5,482 个不同 `hisPid`。
- `VI_ICU_REPORT`：173,381 行；`pid` 去重 22,081；`examTime` 2011-01-03~2026-11-16；`conclusion` 有值 133,149（76.80%）；Top：床旁心电图 23,488、床旁胸片 10,977、床旁彩超 9,149、胸部CT平扫 6,941 等。
- `VI_ICU_PATOPER`：5,448 行；`pid` 去重 4,740；`operStartTime` 2006-09-02~2026-11-16；`operEndTime` 最小 2023-01-24（2023 年前记录缺少结束时间）；名称关键词（CRRT|床旁血液|血液净化|血液透析|血滤|透析）5 条、气管切开 193、纤支镜/支气管镜 13、ECMO 1、气管插管 0、深静脉/中心静脉/PICC 0、俯卧位 0。
- `VI_ICU_HSZ_YYZXJL`：3,619,551 行；`pid` 去重 24,440；`checkTime` 2023-05-31~2026-11-18；`status`：已执行 2,731,893（75.48%）、未执行 625,759（17.29%）、取消 236,945（6.55%）、结束 20,359、暂停 2,781、null 1,372、其他 442；`exeTime` 缺失/非 Date 698,236（19.29%）。
- `VI_ICU_QUALITY` 66 行 + `VI_ICU_QUALITY1` 13 行：仅 2 个指标（同期医院收治患者总数、同期医院患者收治总床日数），不是 ICU 专科质量指标，更不含 ICU-05。
- `VI_ICU_ICD` 46,590 条：按 `icdCode ^A4[01]` 或 `icdName` 含脓毒/感染性休克/败血症匹配 121 条；`VI_ICU_ZYBR.ruYuanDiagnose` 含同类关键词 661/25,265（2.62%）——仅为诊断文本线索，不构成 ICU-05 分母/完成判定。

### 3.7 `icu_monthly_summary` 中 ICU-05 专项核验（重点）

- 全部 1,151 行，指标 23 个（ICU-00 29 行；CAUTI 51 行；ICU-01~ICU-19 共 21 个指标各 51 行），期间 2025-01~2026-12。ICU-05 三个指标（`ICU-05-1h`/`-3h`/`-6h`）共 **153 行**。
- ICU-05 行级统计（注意：同期间同时存在科室行与 `dept_code` 为逗号串的汇总行，**行级相加会重复，不能直接当正式分母**）：
  - 153 行中：有 `pending_review_count` 字段 84 行（54.90%）；`pending_review_count > 0` 78 行（50.98%）；该字段行级合计 2,061（含科室行与汇总行重复；1h/3h/6h 各自行级合计均为 687，三个指标来自同一批患者不能相加）。
  - `candidate_den` 出现 84 行、行级合计 3,978；`raw_den` 出现 86 行、行级合计 3,978；`raw_num` 行级合计 133；`excluded_den`、`excluded_num` 均为 0；`candidate_mode` 仅出现 `active`（其余为 null），未发现 `shadow`。
  - 严格口径相关字段 **`formal_included_count`/`formal_pending_count`/`formal_excluded_count`/`formal_unknown_count`/`no_history_count` 只在 9 行出现**（仅 `2026-08`、`2026-09`、`2026-10` 的 3 个指标各 1 条汇总行，且 `dept_code` 为逗号脏串）：9 行合计 `formal_included_count=1,680`、`formal_pending_count=657`、`formal_excluded_count=4,881`、`formal_unknown_count=0`、`no_history_count=345`、`raw_candidate_count=2,337`（该 9 行）；而 `raw_candidate_count` 在全部 153 行中出现 84 行、合计 4,635。在这些 9 行 `denominator = formal_included_count`、`pending_review_count = formal_pending_count`，显示汇总行已按“pending 不入正式分母”拆分。其余 **144/153 行没有 formal_* 字段**，无法从源表确认其 `denominator` 是否已排除 pending。
  - 月度示例（汇总行）`2026-08 1h`：`rawCandidate 268 = formalIncluded 192 + formalPending 76`；`2026-09 1h`：`259 = 191 + 68`；`2026-10 1h`：`252 = 177 + 75`。
  - `denominator = 0` 41 行（26.80%）；其中 `denominator=0` 且 `value=0` 且 `data_available=true` **8 行（5.23%）**——这是**源表已把分母为 0 写成 0%** 的违规数据，Dashboard 严格分母模块必须在展示层抑制并显示“不可评估”。8 行分布：`2025-09` 的 1h/3h 汇总行（2 行）、`2026-11` 的 3439 科室行（1h/3h/6h 3 行）、`2026-12` 的 1h/3h/6h 汇总行（3 行）。
  - 153 行中汇总行（`dept_code` 含逗号）57 行、干净科室编码行 96 行（11 个科室 × 51 期中的部分行）；行级 `denominator` 合计汇总行 3,283、干净科室行 780，存在同一期同时出现汇总与科室行，**不可混合相加**。
  - 部分行 `dept_code` 为 `配置时认真选择正确的科室,3439,2927,...`（将占位科室与科室清单拼接的脏值），且与同期间各科室行之和**不一致**：
    - 2026-10 `ICU-05-1h`：汇总行分母 177/分子 1（pending 75、candidate_den 177）；科室行 3439 分母 99/分子 1（pending 22）；2927 分母 35/分子 0（pending 12）；99+35=134 ≠ 177。
    - 2026-11 `ICU-05-1h`：汇总行 155/2（pending 59、candidate_den 155、无 formal_*）；3439 行 0/0（value=0、data_available=true）；2927 行 3/0（pending 2）；0+3=3 ≠ 155。
    - 2026-12 `ICU-05-1h`：仅汇总行 0/0（value=0、data_available=true）。
  - 结论：`icu_monthly_summary` 是 ICU-05 的**月度聚合来源**，但存在零分母显示 0%、汇总/科室口径不一致、脏 dept_code、`pending_review_count` 仅部分行提供、`formal_*` 严格口径拆分仅 9/153 行等质量问题；正式分母、pending 分项与分项完整性必须由上游规则/新增 `denominatorComplete` 等字段确认，不能直接信任 `value`。

## 4. 数据质量与完整性发现

### 4.1 身份与隐私字段风险

- `SmartCare.patient` 含姓名、`idCard`（29,415 有值）、`tel`（27,761 有值）、地址等 PII；`DataCenter.VI_ICU_ZYBR` 含姓名、`idcardno`、`tel`、`contactsPhone`、`address` 等；`bGATemp`/`VI_ICU_EXAM`/`REPORT` 等含姓名或 `patName`。
- 本次所有聚合均未向报告输出上述字段值。接入 Dashboard 时应沿用 `REAL_DATA_MAPPING.md` 的“不映射不展示”规则，任何真实数据导出/缓存均需脱敏或去标识化。

### 4.2 重复与多次住院

| 检查项 | 结果 | 影响 |
|---|---|---|
| `patient` 同一 `hisPid` 多文档 | 3,779 组、8,809 条文档（占 29,467 的 29.89%）；多 `icuAdmissionTime` 3,362 组；相同 `icuAdmissionTime` 417 组；分布：2 条 2,949 组、3 条 573 组、4 条 164 组、5 条 55 组、6~10 条 38 组 | 同一患者多次入科/重复档案；按 `hisPid` 直接 JOIN 会出现一对多扇出 |
| `patient` 同一 `mrn` 多 `hisPid` | 0 组（`hisPid` 与 `mrn` 1:1） | 两键等价 |
| `patient` 同一 `idCard` 多文档 | 4,718 组 | 再次提示 PII 与重复档案治理需求 |
| 在院患者携带历史档案 | 17 组 `hisPid` 同时有 admitted 与历史文档 | 当前在院统计必须过滤 `status=admitted`；本次 124 名在院 `hisPid` 无重复（124/124 唯一） |
| `VI_ICU_ZYBR` 同一 `mrn` 多行 | 2 组 × 2 行（4 行），内容完全相同（重复导入） | 先去重再计数；当前在科 127 行中未出现重复 |
| `VI_ICU_ZYYZ` 无 `mrn` 关联检查 | 仅按 `pid` 关联 | 关联键以 `pid = SmartCare.hisPid` 为准 |
| `bGATemp` | 仅 `mrn`，无顶层 `pid`；6,867 个 mrn | 关联 `patient.mrn`（99.84%）或经 `eventExe.pid`（未全量统计） |

### 4.3 标识格式与跨库一致性

- `patient.hisPid` 纯数字 29,467/29,467；`mrn` 纯数字 29,467/29,467；`hisPid` 非 24 位 hex（0 条）；`patient._id` 为 24 位 hex。
- DataCenter `pid` 数值格式与 SmartCare `hisPid` 相同（非 ObjectId）；在 `VI_ICU_ZYBR` 5,000 条抽样配对检查中 `ZYBR.pid` 与 `patient.hisPid` 按 `mrn` 配对 **5,000/5,000 一致**。
- DataCenter `VI_ICU_EXAM`/`EXAM_ITEM` 使用 `hisPid`，`VI_ICU_REPORT`/`PATOPER`/`HSZ_YYZXJL`/`ZYYZ` 使用 `pid`，均映射到 SmartCare `patient.hisPid`，**不是** `patient._id`。
- `SmartCare.bedside`/`score`/`drugExe` 等使用 `pid` 字符串，指向 `patient._id`（24 位 hex）；跨系统关联时需转换为 `hisPid` 才能与 DataCenter 对接。
- 跨库患者关联汇总（详见 `DATA_RECONCILIATION_REPORT.md` 第 2 节）：
  - DataCenter `ZYBR` 去重 `pid` 25,263，能匹配 SmartCare `hisPid` 24,437 → **96.73%**；反向 SmartCare 去重患者 24,437 全部出现在 ZYBR → **100%**（24,437/24,437）。
  - 其余 DataCenter 集合匹配率（各自去重 pid 对 SmartCare）：ZYBR 96.73%（24,437/25,263）；ZYYZ 96.75%（24,267/25,083）；EXAM 100%（21,396/21,396，但只覆盖 SmartCare 患者的 87.56%）；EXAM_ITEM 100%（129/129）；REPORT 97.48%（21,525/22,081）；PATOPER 92.97%（4,407/4,740）；HSZ_YYZXJL 96.81%（23,660/24,440）。unmatched 为历史外部记录或未同步患者。

### 4.4 时间字段异常

- **未来日期**：`bedside` 有 966 条 `time > 2026-12-25`（最大值 2030-11-03）；`nurseRecords` 有 1 条（最大值 2027-01-02）。`bedside` 的 `param_in_day`/`param_out_day` 在已出院患者上出现 2026-11-18~2030-11-03 的日汇总（1,047 条 / 6 人），疑为出院后自动外推/计划记录。
- **年份跨度过大**：`bedside` 最早 2001-01-13；`nurseRecords` 最早 2001-07-20；`score` 最早 2023-07-09；`VI_ICU_REPORT.examTime` 最早 2011-01-03；`VI_ICU_PATOPER.operStartTime` 最早 2006-09-02；`VI_ICU_EXAM.collectTime` 最早 2000-01-09。需区分“补录历史”与脏数据。
- **缺失/不一致时间**：`VI_ICU_ZYYZ` 18 行 `orderType/status/orderTime` 缺失；`VI_ICU_ZYBR.dischargeTime` 空 107 行；`VI_ICU_PATOPER.operEndTime` 最小 2023-01-24 而 start 最早 2006；`VI_ICU_HSZ_YYZXJL.exeTime` 缺失 698,236 行（19.29%）；`patient.admissionTime` 与 `icuAdmissionTime` 在多数记录相等，但存在跨月差异（如 `admissionTime` 2026-08-20、`icuAdmissionTime` 2026-09-03 的样本），说明两者是“入院时间”与“ICU 入科时间”，不能互换。
- **日期格式**：主要业务集合使用 BSON Date；`VI_ICU_ZYBR` 关键时间为 Date；`alert_records.source_time` 等为字符串/Date 混合（代码侧 use 时需统一解析，缺失不补造）。本报告时间均按存储 UTC 展示。

### 4.5 业务状态/配置异常

- `patient.status` 存在拼写错误值 `invaild`（1 条）与 `valid`（1 条）、`wait_admitted` 3 条、`wait_discharged` 21 条；在院统计应只取 `admitted`。
- `VI_ICU_ZYBR` 在科 127 与 `patient.status=admitted` 124 不一致：多出的 3 人分别是 1 名 `invalid` + 2 名 `wait_admitted`（DataCenter 未同步最终状态），差值 3/127=2.36%。在院统计以 SmartCare 124 为准时需说明来源。
- `department` 表含占位记录 `配置时认真选择正确的科室`；`icu_monthly_summary` 汇总行的 `dept_code` 是该占位文本拼接科室清单的脏值。
- `configBed` 仅 8 个字段（`_id,hisName,showName,centralName,deptCode,_class` 等），**没有占用状态/患者 ID/空床标志**；床位占用只能通过 `patient(status=admitted).deptCode+hisBed` 与 `configBed.showName/hisName` 关联推导（本次 124/124 匹配）。因此“真实空床配置”若指实时床位占用/空床状态，数据库本身不提供。
- `icu_monthly_summary` 零分母 0% 违规 8 行（见 3.7）；`pending_review_count` 字段只覆盖 84/153 行 ICU-05 行；严格口径 `formal_included_count`/`formal_pending_count`/`formal_excluded_count`/`formal_unknown_count` 只在 9/153 行出现（2026-08~10 汇总行），其余 144 行无法确认分母是否已排除 pending。
- `score_records` 的脓毒症 Bundle 全部 542 行无完成元素（抗生素/乳酸/血培养完成 0，液体复苏全为 not_applicable），`compliant_1h=true` 为 0 行；时间仅 2026-03-25~03-31。
- `DanBZYujing` 仅有 2023-10-18~10-23 六天数据（28,488 条，四类各 7,122）；`infectionShock` 仅 97 条且截止 2024-09-08；`infectionShockV2` 仅 30 条；这些集合不适合作为近期脓毒症/休克现患率数据源。
- `VI_ICU_KSXX`/`VI_ICU_YLZ` 与 SmartCare 科室编码体系不一致：KSXX 仅 11/1,360 行匹配 ICU 11 个科室 code；YLZ 262 行无任何行匹配（0/262）。医疗组/科室映射需另行确认编码表。
- `VI_ICU_QUALITY`（66 行）与 `VI_ICU_QUALITY1`（13 行）仅 2 个医院级指标，不能用于 ICU 专科质量或 ICU-05 看板。

### 4.6 数据新鲜度（截至 2026-12-25）

| 集合 | 数据最早 | 数据最新 | 相对审计日滞后 | 说明 |
|---|---|---|---|---:|
| `patient.bedTime` | — | 2026-12-25T08:28Z | 0 天 | 床位快照字段为每日刷新 |
| `alert_records` | 2026-11-10 | 2026-12-06 | ~19 天 | 仅近 27 天 |
| `nurse_reminders` | 2026-03-15 | 2026-12-05 | ~20 天 | — |
| `drugExe` | 2023-01-31 | 2026-11-24 | ~31 天 | — |
| `nurseRecords` / `HSZ_YYZXJL` | 2001-07-20 / 2023-05-31 | 2027-01-02（异常）/ 2026-11-18 | ~37 天 | 含未来异常 1 条 |
| `bedside` | 2001-01-13 | 2030-11-03（异常）；有效密集至 2026-11-17 | ~38 天 | 966 条未来记录 |
| `VI_ICU_ZYYZ` / `VI_ICU_EXAM` / `VI_ICU_EXAM_ITEM_20261116` | 2020-10-14 / 2024-06-19 / 2026-03-17 | 2026-11-16 | ~39 天 | 同步截止 2026-11-16 |
| `VI_ICU_REPORT` / `VI_ICU_PATOPER` | 2011-01-03 / 2006-09-02 | 2026-11-16 | ~39 天 | — |
| `VI_ICU_EXAM_ITEM` | 2026-11-09 | 2026-11-16 | ~39 天 | 仅 8 天切片 |
| `score_records` | 2026-03-25 | 2026-03-31 | ~269 天 | 仅 7 天；与月度表覆盖到 2026-12 不一致 |
| `DanBZYujing` | 2023-10-18 | 2023-10-23 | ~2.2 年 | 仅 6 天 |
| `infectionShock` | 2023-11-20 | 2024-09-08 | ~1.3 年 | 陈旧 |

**结论：源库并不是一条实时同步链路，`bedside` 与 DataCenter 主业务表整体滞后约 31~39 天，且存在个别“未来时间”脏数据；用于“实时监护/实时告警/当日统计”时必须先解决同步延迟与时间清洗，不能直接把库内最新记录当作当前时刻。**

## 5. 空集合与仅结构存在（SCHEMA_CONFIRMED）

- SmartCare 60 个空集合中包含 `icu_indicator_exclusion`（0）、`prone_quality_daily`（0）、`alert_outcomes`（0）等；`sepsis_clinical_observation` **不存在**（既非空集合也不存在）。
- 大量配置/日志/科研表（如 `ai_generated_content_logs` 56、`clinical_document_drafts` 20、`whatif_query_log` 48）记录量很小，仅能证明结构存在，不能支撑规模化的 AI 临床功能。
- DataCenter `VI_ICU_BLOOD_SUPPLY` 为空，`INTERNAL_CONFIG`/`padInfoConfig`/`ydy_heartbeat` 各 1 条（配置/元数据）。

## 6. 九项独立完成度总览（详细分子/分母/证据见 `FEATURE_DATA_COVERAGE.md`）

| 维度 | 分子/分母 | 比例 | 计算口径 | 主要标记 |
|---|---:|---:|---|---|
| 页面完成度 | 13/13 | 100.00% | 页面路由与页面组件已实现 / 声明页面（仅结构完成；真实端到端验证 0/13） | API_CONFIRMED（结构）；真实联调 BLOCKED |
| API 完成度 | 17/17 | 100.00% | 已实现 API 路由 / 声明 API 路由（仅结构完成；14 个临床/数据依赖路由真实联调 0/14；3 个平台路由） | API_CONFIRMED（结构）；真实联调 BLOCKED |
| SmartCare 数据覆盖率 | 15/20 | 75.00% | 20 项功能中核心数据域在 SmartCare 内完整存在真实记录的功能数 | REAL_CONFIRMED（源库） |
| DataCenter 数据覆盖率 | 8/20 | 40.00% | 20 项功能中核心数据域在 DataCenter 内完整存在真实记录的功能数 | REAL_CONFIRMED（源库） |
| 字段映射完成度 | 10/20 | 50.00% | 有真实适配器/接口字段映射的功能数 / 20（观测参数级映射 15/15=100%） | API_CONFIRMED（契约） |
| 患者关联成功率 | 24,437/25,263 | 96.73% | DataCenter ZYBR 去重患者匹配 SmartCare 的去重 `hisPid` 数 / DataCenter 去重患者数；反向 24,437/24,437=100% | REAL_CONFIRMED |
| 临床计算完成度 | 7/10 | 70.00% | 10 项验算域中已在 Dashboard 代码实现确定性规则/测试的项数（真实端到端验证 0/10） | API_CONFIRMED（代码）；真实联调 BLOCKED |
| 实时监护完成度 | 0/3 | 0.00% | 端到端可运行真实实时链路能力项：真实实时流、设备/高频数据接入映射、实时告警推送（数据就绪 3/6=50%） | NOT_IMPLEMENTED / DEMO_ONLY（SSE） |
| AI 功能完成度 | 1/6 | 16.67% | 6 项 AI 能力中端到端已实现项数（仅 `/api/agent` 路由与 Provider 抽象契约） | NOT_IMPLEMENTED / BLOCKED |

> 说明：九项维度分别独立统计，**禁止合并为单一百分比**。上表只做导航，任何结论以分维度明细及原始聚合数字为准。

## 7. 审计阻塞与无法验证项

1. **Dashboard 真实模式未配置/未联调**：本次未发现可验证的真实后端地址/令牌配置（`QUALITY_API_BASE_URL`、`AGENT_API_BASE_URL` 未配置；`CLINICAL_API_BASE_URL` 未探测到运行中的真实服务），因此所有页面/API 的“真实数据端到端”均无法运行验证，只能做代码与数据库双侧核对，统一标记 BLOCKED。
2. **Java `clinical-data` 源集合缺失**：`docs/REAL_DATA_MAPPING.md` 所指 `sepsis_clinical_observation` 不在 SmartCare/DataCenter（259+23 个集合均无）。不排除 Java 后端连接了其他未授权扫描的数据库或使用内存/其他存储；按审计边界不扫描其他库，故该路径标记 BLOCKED，需在联调阶段由上游确认数据实际落库位置。
3. **真实实时推送**：`/api/realtime/stream` 真实模式固定返回 503 `realtime_not_configured`，仅 Demo SSE；不做“轮询冒充推送”。
4. **真实 AI Provider**：`lib/ai-provider.ts` 在真实模式下需 `AGENT_API_BASE_URL`，未配置返回未配置错误且禁止 Demo Provider；无可验证的真实 AI 调用。
5. **真实 ML 模型**：`lib/risk-view.ts` / `model.prediction` 真实模式恒为 null，只有趋势规则；SmartCare 中虽有 `integrated_risk_reports` 等输出，但 Dashboard 未映射，不能宣称模型预测已接入。
6. **未运行测试**：`tests/*.test.ts` 共 20 个文件存在且覆盖契约/fixture，但本轮为只读数据库审计，未执行 `npm test`，不将其计为“已通过”。
7. **未核验患者级明细质量**：`bedside` 62.5M 条未逐条复核；本报告对其做全量计数/分布/关键指标覆盖，未做临床真实性抽样判读。

## 8. 证据文件（本地临时目录，未纳入仓库）

- `C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\db-overview.json`：两库集合清单、精确计数、字段类型、索引、范围（含未脱敏原始样本，仅本地使用，禁止外传）。
- `sc-metrics.json` / `sc-metrics2.json`：SmartCare 指标聚合（患者/评分/床旁/给药/护理/告警等）。
- `dc-metrics.json`：DataCenter 指标聚合（ZYBR/ZYYZ/EXAM/EXAM_ITEM/REPORT/PATOPER/HSZ/QUALITY 等）。
- `reconcile.json`：重复、跨库对账、床位占用、ICU-05、脓毒症/休克、检验关键项、时间对比。
- `extra.json`：在院患者覆盖、参数名/关键床旁 code、明细缓存、月度 ICU-05 行等。
- 只读脚本：`scan-overview.js`、`sc-metrics.js`、`sc-metrics2.js`、`dc-metrics.js`、`reconcile.js`、`extra.js`、`more.js`、`q3.js`~`q8.js`。
