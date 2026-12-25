# ICU Clinical Dashboard 跨库数据对账与一致性验证报告

- 生成日期：2026-12-25（UTC）；审计快照 `now=2026-12-25T10:28~10:55Z`
- 范围：只读 `SmartCare`、`DataCenter`；对照 `D:\icu-clinical-dashboard` 代码规则（`lib/icu05-denominator.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/quality-adapter.ts`、`lib/department-stats.ts`、`lib/workspace-data.ts`、`lib/adapters/mapping.ts` 等）。
- 脱敏声明：仅列聚合数字、编码与字段名；不输出患者姓名、住院号、证件号、电话、地址、医生姓名等 PII；抽样仅以哈希或计数形式引用。
- 方法：全部数值来自 MongoDB 只读 `countDocuments`/`distinct`/`aggregate`（`$group`/`$sum`/`$addToSet`/`$setIntersection` 等），脚本在 `C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`；**未修改任何数据/索引/配置**；未运行 `npm test`。
- 全部比例为实测分子/分母；分母为 0 或分项不全时不计算百分比、不显示 0%。

## 0. 对账总表

| # | 对账项 | 关键结果（分子/分母） | 判定 | 状态 |
|---:|---|---|---|---|
| R1 | 在院患者与科室分布 | SmartCare `admitted` 124 vs DataCenter 在科 127，交集 124/124；仅 DC 3 人 | 两库在院口径差 3 人（2.36% of 127） | `REAL_CONFIRMED`；差异 `BLOCKED` 待确认权威口径 |
| R2 | 床位配置与占用 | 在院 124 / `configBed` 161 = 77.02%，空床 37；124/124 入在院床位匹配 | 占用可推导；`configBed` 无状态字段 | `REAL_CONFIRMED`；真实空床状态 `NOT_IMPLEMENTED` |
| R3 | 患者主档唯一性与重复 | 29,467 文档；去重 `hisPid` 24,437；重复 3,779 组/8,809 条（29.89%）；在院 124 `hisPid` 唯一 | 重复来自多次住院/历史文档；不可裸 JOIN | `REAL_CONFIRMED` |
| R4 | 跨库患者关联成功率 | ZYBR 24,437/25,263 = 96.73%；反向 24,437/24,437 = 100% | 主索引高关联；未匹配为历史外部/未同步记录 | `REAL_CONFIRMED` |
| R5 | 生命体征时序覆盖 | `bedside` 62,544,156；在院 124/124；未来时间 966 条 | 源库可支撑时序；有 966 条未来脏数据、主表滞后 | `REAL_CONFIRMED`；时间清洗 `BLOCKED` |
| R6 | 检验/血气/检查覆盖 | 在院乳酸 104/124、血小板 99/124、肌酐 98/124、胆红素 102/124、PaO₂ 87/124；报告 110/124；血气 57/124 | 真实检验/检查数据充足但仅 DataCenter；Dashboard 未映射 | `REAL_CONFIRMED`（源） |
| R7 | 评分与 SOFA/APACHE II 组件 | `score` 4,464,341；在院任意评分 124/124、GCS 66/124、APACHE II 19/124、SOFA 1/124 | SOFA 实时子项严重不足；APACHE II 无计算 | `REAL_CONFIRMED`（源）；计算 `BLOCKED`/`NOT_IMPLEMENTED` |
| R8 | ICU-05 月度质控分母/分子/pending_review | 153 行；`pending_review_count` 84/153 行；零分母 41 行、违规 8 行；`formal_*` 仅 9/153 行 | 严格口径与源表存在明显冲突/不完整 | `REAL_CONFIRMED`（源）；严格口径 `BLOCKED` |
| R9 | ICU-05 患者级 Bundle 542 状态 | 542 条/211 人；`overdue_3h` 526、`overdue_1h` 10、`pending` 6；完成元素全 0；`compliant_1h=true` 0 | 仅 7 天切片且分项全 0，判不完整 | `REAL_CONFIRMED`（不完整）；`BLOCKED` |
| R10 | 医嘱/护理/置管/CRRT/预警/脓毒症诊断 | 医嘱 `ZYYZ` 在院 124/124；`drugExe` 103/124；护理执行 123/124；置管 95/124；CRRT 专有缺失；脓毒症诊断在院 0 | 源数据有，Dashboard 无接口；CRRT/脓毒症结构化不足 | `REAL_CONFIRMED`（源）；`NOT_IMPLEMENTED` |
| R11 | 数据时间、未来时间、0 分母、字典/科室码异常 | 未来 966 条；0 分母 41 行/违规 8 行；脏科室码 57 行；`KSXX` 11/1,360、`YLZ` 0/262 | 源库存在系统性质量/映射缺陷 | `REAL_CONFIRMED`；修复需联调/清洗 |

---

## R1. 在院患者与科室分布对账

**方法**：SmartCare `patient` 取 `status='admitted'`，按 `deptCode` 分组计数；DataCenter `VI_ICU_ZYBR` 取 `zyzt='在科'`，按 `deptCode` 分组；以 `patient.hisPid = ZYBR.pid` 求交集/差集（`$setIntersection`/`$setDifference`），并核对交集的 `deptCode`。

| 科室编码 | SmartCare `admitted` | DataCenter 在科 | 交集 | 仅 DC | 差异 |
|---|---:|---:|---:|---:|---|
| 2915 | 3 | 3 | 3 | 0 | 0 |
| 2927 | 15 | 15 | 15 | 0 | 0 |
| 2953 | 8 | 8 | 8 | 0 | 0 |
| 2964 | 8 | 10 | 8 | 2 | +2 |
| 3409 | 10 | 11 | 10 | 1 | +1 |
| 3412 | 8 | 8 | 8 | 0 | 0 |
| 3414 | 14 | 14 | 14 | 0 | 0 |
| 3439 | 29 | 29 | 29 | 0 | 0 |
| 3442 | 8 | 8 | 8 | 0 | 0 |
| 3452 | 11 | 11 | 11 | 0 | 0 |
| 3487 | 10 | 10 | 10 | 0 | 0 |
| **合计** | **124** | **127** | **124** | **3** | **+3** |

- 交集 124 人；仅 SmartCare 0 人；仅 DataCenter 3 人（2964 2 人、3409 1 人）；交集科室不一致 0 人。
- SmartCare 全量 `patient` 29,467 状态分布：`discharged` 24,232 / `invalid` 5,085 / `admitted` 124 / `wait_discharged` 21 / `wait_admitted` 3 / `invaild` 1（拼写异常）/ `valid` 1；DataCenter `ZYBR` 25,265 行中 `在科` 127、`出科` 25,138。
- 多出的 3 人在 SmartCare 的非 admitted 状态为：`invalid` 1 人、`wait_admitted` 2 人（DataCenter `zyzt` 仍显示在科，状态未同步最终值）。
- 计算：两库在院集合 Jaccard = 124/(124+3) = 124/127 = 97.64%；DataCenter 在科相对 SmartCare 在院多出 3/127 = 2.36%。
- 在院 124 主档关键字段覆盖：`medicalGroup`、`bedDoctor`、`hisBed`、`birthday`、`gender`、`admissionType`、`hisAdmissionTime`、`icuAdmissionTime` 均 124/124；诊断字段 123/124（缺失 1 人，显示未知，不编造）。

**代码口径对照**：Dashboard 不直连两库读取 `status`/`zyzt`，在科范围由真实 API 返回与宿主范围限定；本次仅从源库对账，权威口径需上游联调确认（`BLOCKED`）。`docs/REAL_DATA_MAPPING.md` 已说明真实模式患者列表以 Java/patient-card 为准。

---

## R2. 床位配置与占用对账

**方法**：`configBed` 按 `deptCode` 统计配置床位数；SmartCare `patient(status='admitted')` 按 `deptCode` 统计在院；在院 `hisBed` 与 `configBed.showName`/`hisName` 按科室配对（`$lookup` 式集合交集）；占用率 = 在院人数 / 配置床位数。

| 科室编码 | 配置床位 | 在院 | 占用率 | 空床（配置−在院） |
|---|---:|---:|---:|---:|
| 2915 | 8 | 3 | 37.50% | 5 |
| 2927 | 18 | 15 | 83.33% | 3 |
| 2953 | 13 | 8 | 61.54% | 5 |
| 2964 | 10 | 8 | 80.00% | 2 |
| 3409 | 12 | 10 | 83.33% | 2 |
| 3412 | 9 | 8 | 88.89% | 1 |
| 3414 | 23 | 14 | 60.87% | 9 |
| 3439 | 31 | 29 | 93.55% | 2 |
| 3442 | 10 | 8 | 80.00% | 2 |
| 3452 | 12 | 11 | 91.67% | 1 |
| 3487 | 15 | 10 | 66.67% | 5 |
| **合计** | **161** | **124** | **77.02%** | **37** |

- 占用率 124/161 = 77.02%；空床 37/161 = 22.98%；分科室占用率范围 37.50%（2915）~93.55%（3439）。
- 在院 124 人 `hisBed` 全部在 `configBed` 中有匹配（124/124 = 100%）；`(deptCode,hisBed)` 在 configBed 唯一（124/124）；`hisBed` 字段在院覆盖 124/124。
- `configBed` 字段实测：`_id,hisName,showName,centralName,deptCode,_class,bgaName,anaName`——**无 status、patientId、空床标志、实时占用字段**。`department` 12 行 = 11 个真实 ICU 科室码 + 1 条脏占位 `配置时认真选择正确的科室`。
- 敏感性：若用 DataCenter 在科 127 人，则占用 127/161 = 78.88%，空床 34；但 DataCenter 多 3 人状态未同步，本报告主口径采用 SmartCare 在院 124。

**代码口径对照**：`lib/department-stats.ts` 在真实模式下由适配器患者截面推导 `totalBeds/occupied/emptyBeds/usageRate`；`admissionsToday/transfersIn/transfersOut/dischargesToday` 真实模式恒 `null`（无接口，不推算）；`avgLosDays` 由入科时间计算，缺失计 `losMissing`，不编造。因此 124/161=77.02% 可由源库复算，但 Dashboard 真实入口尚未联调（`BLOCKED`）。真实空床/床位实时状态在源库和代码中均不存在（`NOT_IMPLEMENTED`）。

---

## R3. 患者主档唯一性、重复与跨库关联

**方法**：SmartCare `patient` 按 `hisPid`/`mrn` 分组统计重复；DataCenter `VI_ICU_ZYBR` 按 `pid`/`mrn` 分组；以去重集合与全量集合分别计算匹配率；对 `bGATemp` 以 `mrn` 关联。

### R3.1 重复与唯一性

| 检查 | 实测 | 计算/影响 |
|---|---|---|
| SmartCare `patient` 总文档 | 29,467 | — |
| 去重 `hisPid` | 24,437 | 24,437/29,467 = 82.93% 为去重患者；去重 `mrn` 同为 24,437 |
| 同一 `hisPid` 多文档 | 3,779 组 / 8,809 条 | 8,809/29,467 = 29.89% 文档处于重复组 |
| 重复组规模分布 | 2 条 2,949 组；3 条 573 组；4 条 164 组；5 条 55 组；6 条 21 组；7 条 8 组；8 条 4 组；9 条 3 组；10 条 2 组 | 组内文档数合计 8,809 校验通过 |
| 重复组内 `icuAdmissionTime` | 多 `icuAdmissionTime` 3,362 组；相同 `icuAdmissionTime` 417 组 | 多数为多次入科/历史档案 |
| 含 `admitted` 的重复组 | 17 组 | 直接按 `hisPid` 关联会把在院与历史文档拼在一起 |
| 在院 124 的 `hisPid` 唯一性 | 124/124 唯一 | 在院截面 1 人 1 文档，可直接按 `hisPid` 关联 |
| 同一 `hisPid` 多 `mrn` | 0 组 | `hisPid` 与 `mrn` 在 SmartCare 内 1:1（去重 24,437） |
| SmartCare `idCard` 重复 | 4,718 组 | 隐私/弱标识字段，**不用于关联、不输出值** |
| DataCenter `ZYBR` 行数 | 25,265 | 去重 `pid` 25,263；去重 `mrn` 25,263 |
| DataCenter `ZYBR` 重复 | 2 组 `mrn` 各 2 行（4 行） | 均为出科记录且组内两行完全重复；聚合先按 `mrn`/`pid` 去重 |
| 跨库同一 `mrn` 多 `hisPid` | 0 | 两库标识映射一致 |

### R3.2 跨库关联（R4 内容合并展示）

| 源集合/表 | 去重标识数 | 匹配 SmartCare 数 | 关联成功率 | 匹配行/总行（参考） |
|---|---:|---:|---:|---:|
| `VI_ICU_ZYBR.pid` | 25,263 | 24,437 | 96.73% | 24,439/25,265 = 96.73% |
| 反向：SmartCare 去重 `hisPid` | 24,437 | 24,437 | 100.00% | — |
| `VI_ICU_ZYYZ.pid` | 25,083 | 24,267 | 96.75% | 8,246,131/8,562,033 = 96.31% |
| `VI_ICU_EXAM.hisPid` | 21,396 | 21,396 | 100.00% | —（覆盖 SmartCare 去重患者 21,396/24,437 = 87.56%） |
| `VI_ICU_EXAM_ITEM.hisPid` | 129 | 129 | 100.00% | 55,471 行（仅 8 天切片） |
| `VI_ICU_EXAM_ITEM_20261116.hisPid` | 6,210 | 6,210 | 100.00% | 2,417,367 行；其中乳酸 5,482 人 |
| `VI_ICU_REPORT.pid` | 22,081 | 21,525 | 97.48% | 167,885/173,381 = 96.83% |
| `VI_ICU_PATOPER.pid` | 4,740 | 4,407 | 92.97% | 5,064/5,448 = 92.95% |
| `VI_ICU_HSZ_YYZXJL.pid` | 24,440 | 23,660 | 96.81% | 3,455,213/3,619,551 = 95.46% |
| SmartCare `bGATemp.mrn` | 6,867 | 6,856 | 99.84% | 在院 57/124（1,713 条） |

- 配对抽样：SmartCare `(hisPid, mrn)` 与 DataCenter `ZYBR (pid, mrn)` 抽样 5,000 组一致 5,000/5,000（100%）；抽检 5,000 个 `mrn` 一致 5,000/5,000。
- 患者关联成功率（九维度口径）：**24,437/25,263 = 96.73%**（DataCenter 去重患者匹配 SmartCare 去重 `hisPid`）；反向 **24,437/24,437 = 100.00%**。
- 未匹配的 826 个 ZYBR 去重患者（826/25,263 = 3.27%）来自历史外部记录或未同步患者，不能归为 Dashboard 当前患者。

**代码口径对照**：`lib/identity.ts` 以外部 `id/encounterId` 派生内部 id，不直接用数据库 `_id`/`hisPid`；`lib/workspace-data.ts` 真实模式扩展数据不造数。多次住院/历史 stay 选择在真实模式不支持指定 encounter（界面明示限制），与源库重复组现象一致。

---

## R5. 生命体征时序覆盖对账（SmartCare `bedside`）

**方法**：全量 `bedside` 计数/范围；在院 124 的 `pid` 关联；以 2026-11-16~17 窗口统计每人记录数/参数种类数；对关键 `code` 统计覆盖人数与条数；未来时间按 `time > now`（now=2026-12-25）统计。

- 全量：62,544,156 条；时间范围 2001-01-13T23:00Z ~ 2030-11-03T23:00Z；valid：true 61,560,657（98.43%）、false 702,997（1.12%）、null 280,502（0.45%）。
- 患者覆盖：distinct `pid` 24,340；匹配 `patient._id` 24,325（99.94%）；在院 124/124 有记录（100%）。
- 在院 124 全量 `bedside` 命中 1,170,483 条（人均 9,439.4 条 = 1,170,483/124），人均 59.03 个不同 `code`；在 2026-11-10~2026-11-18 的 8 天窗口内 124/124 均有记录，人均 3,034.5 条（最少 74、最多 12,154），人均 54.3 个 `code`。在院最新记录止于 2026-11-16T19:00Z~2026-11-17T23:00Z；相对审计日 2026-12-25，`bedsideLast24hFromNow=0`、`bedsideLast7dFromNow=0`（库内无近期记录）。
- 未来/越界记录：`time > now` 共 **966 条**（全部为 `param_in_day` 483 条 + `param_out_day` 483 条，来自 6 名 `discharged` 患者，最大时间 2030-11-03T23:00Z）；若按 2026-11-18 之后统计为 1,047 条（另含 3 条 `param_DabianColor`/`param_daBianAmount`/`param_DabianXingzhuang`，时间 2026-12-18T07:00Z，同属已出科患者）。在院 124 人无未来时间记录。

### 在院 124 关键参数覆盖（窗口/全量查询命中）

| `bedside.code` | 含义（字段/配置） | 覆盖患者数 | 覆盖率 | 条数 |
|---|---|---:|---:|---:|
| `param_HR` | 心率 | 124 | 100.00% | 34,280 |
| `param_spo2` | 血氧饱和度 | 124 | 100.00% | 34,237 |
| `param_resp` | 呼吸 | 124 | 100.00% | 34,260 |
| `param_nibp_s` | 无创收缩压 | 124 | 100.00% | 32,579 |
| `param_nibp_d` | 无创舒张压 | 124 | 100.00% | 32,580 |
| `param_nibp_m` | 无创平均压 | 110 | 88.71% | 32,189 |
| `param_T` | 体温 | 124 | 100.00% | 13,380 |
| `param_ibp_s` | 有创收缩压 | 46 | 37.10% | 10,956 |
| `param_ibp_d` | 有创舒张压 | 46 | 37.10% | 10,961 |
| `param_ibp_m` | 有创平均压 | 47 | 37.90% | 10,953 |
| `param_TiWei` | **体位**（不是体温） | 115 | 92.74% | 16,483 |
| `param_ETCO2` | 呼气末二氧化碳 | 44 | 35.48% | 14,782 |
| `param_cvp` | 中心静脉压 | 37 | 29.84% | 10,610 |
| `param_FiO2` | 吸入氧浓度 | 68 | 54.84% | 26,186 |
| `param_XiYangNongdu` | 吸氧浓度（单位空） | 67 | 54.03% | 7,797 |
| `param_XiYangTuJing` | 吸氧途径（名称待确认，不映射为数值） | 113 | 91.13% | 30,315 |
| `param_vent_peep` | PEEP/EPAP | 65 | 52.42% | 19,813 |
| `param_vent_vt` | 潮气量 VTe | 63 | 50.81% | 19,636 |
| `param_vent_resp` | 呼吸机呼吸频率 | 62 | 50.00% | 19,745 |
| `param_niaoLiang` | 尿量 | 117 | 94.35% | 8,429 |
| `param_score_gcs_obs` | GCS 评分（字符串） | 66 | 53.23% | 22,984 |

- 全面参数：`bedside` 共 1,559 种 `code`；全局 Top 含 `param_HR` 2,444,796、`param_spo2` 2,442,088、`param_resp` 2,437,793、`param_nibp_s` 2,186,633、`param_nibp_d` 2,182,864、`param_PR` 2,112,586、`param_nibp_m` 1,985,860、`param_XiYangTuJing` 1,825,070、`param_床头抬高30°~45°` 1,723,411、`param_Yishi` 1,561,821、`param_YaoYeti_in_hour` 1,539,526、`param_score_gcs_obs` 1,076,637、`param_TiWei` 967,309、`param_FiO2` 945,813、`param_HuXiMoShi` 940,600、`param_vent_peep` 756,836、`param_vent_vt` 732,279、`param_T` 709,231 等；这些非 `MetricCode` 参数（体位/吸氧途径/床头角度/呼吸模式等）不映射为生命体征数值。
- 代码口径对照：`lib/adapters/mapping.ts` 对 `clinical-data` 观测的规则是未来时间（>asOf+5min）/1970/非法时间剔除、生理不合理值剔除并计数、同 stay+指标+时刻去重、未知编码/单位剔除；`lib/data-quality.ts` 时效阈值：生命体征 2h、GCS 4h、乳酸 8h、PF 12h、检验 24h（待现场确认）。`lib/workspace-data.ts` 真实模式不造数。源库 `bedside` 参数与 Java `clinical-data.parameterCode` 的桥接未在审计代码中找到；`param_TiWei` 必须显式排除，不能映射为体温。

---

## R6. 在院检验/血气/检查覆盖对账（DataCenter 为主）

**方法**：以 SmartCare `patient(status='admitted')` 的 124 个 `hisPid` 关联 DataCenter `VI_ICU_EXAM_ITEM_20261116`、`VI_ICU_EXAM`、`VI_ICU_REPORT`；以 `mrn` 关联 SmartCare `bGATemp`；按项目名正则归类统计去重患者数与条数（同一患者多条只计 1 人）。

### R6.1 在院 124 关键检验（`VI_ICU_EXAM_ITEM_20261116`，2026-03-17~2026-11-16 全量备份）

| 项目 | 口径（`itemName` 正则） | 覆盖患者数 | 覆盖率 | 条数 | 最新时间范围（患者最新值） |
|---|---|---:|---:|---:|---|
| 乳酸 | `乳酸|LAC` | 104 | 83.87% | 2,347 | 2026-10-18T01:32Z ~ 2026-11-16T08:11Z |
| 血小板 | `血小板|PLT` | 99 | 79.84% | 4,844 | 2026-11-06T00:36Z ~ 2026-11-16T08:06Z |
| 肌酐 | `肌酐|CREA` | 98 | 79.03% | 1,031 | 2026-10-26T00:27Z ~ 2026-11-16T07:41Z |
| 胆红素 | `胆红素|TBIL|DBIL` | 102 | 82.26% | 1,530 | 2026-10-26T00:27Z ~ 2026-11-16T07:41Z |
| PaO₂ | `氧分压|PO2|PaO2` | 87 | 70.16% | 6,031 | 2026-10-16T15:33Z ~ 2026-11-16T08:11Z |

- 全量备份表：2,417,367 行、6,210 个去重 `hisPid`（全部匹配 SmartCare）；按项目名计数：乳酸 40,940（`LAC` 按编码/名称口径 40,884 行、5,482 人）、肌酐 26,485、胆红素 39,472、血小板 98,497、白细胞 28,038、PCT 7,136、P/F 24,071、PH 32,177。乳酸时间范围 2026-03-17T06:24Z ~ 2026-11-16T08:11Z。
- 注意切片表 `VI_ICU_EXAM_ITEM`（当前表）仅 55,471 行、129 个 `hisPid`（全部匹配）、仅 2026-11-09~2026-11-16 8 天；与备份表 `EXAM_ITEM_20261116` 不是同一时间覆盖，不能混用。
- 在院 124 在备份表命中 54,891 条（全部项目合计），覆盖 124/124。

### R6.2 在院检验/检查申请与报告（`EXAM`、`REPORT`）

| 表 | 全量 | 去重患者/匹配 | 在院 124 覆盖 | 说明 |
|---|---:|---|---|---|
| `VI_ICU_EXAM` | 732,566 | 21,396 `hisPid`，匹配 21,396（100%）；覆盖 SmartCare 去重 87.56% | 124/124（8,936 条） | 血气项目 top：血气分析(沃芬GEM-5000) 35,847、JN_重症血气 31,815、血图分析1 26,095、重症血气 18,102、降钙素原 17,976、两对半 14,805；时间 2024-06-19~2026-11-16 |
| `VI_ICU_REPORT` | 173,381 | 22,081 `pid`，匹配 21,525（97.48%） | 110/124（88.71%），1,368 条 | `conclusion` 有值 133,149/173,381=76.80%；top 床旁心电图 23,488、床旁胸片 10,977、床旁彩超 9,149、胸部CT 6,941、心脏彩超 6,145；examTime 2011-01-03~2026-11-16 |
| SmartCare `bGATemp` | 111,021 | 6,867 `mrn`，匹配 6,856（99.84%） | 57/124（45.97%），1,713 条 | 时间 2023-08-29~2026-11-16（在院 2026-02-11~2026-11-16）；5 个样本与 `VI_ICU_EXAM.authTime` 同一 reportID 且 inputTime 与 authTime 差 <1 分钟；只证明 5/5 样本时间/项目对齐，不能当全量报告对齐 |

- 异常：`VI_ICU_EXAM.collectTime` 最小 2000-01-09（异常早于业务时间）；`bGATemp` 仅 `mrn` 关联、无顶层 `pid`；`bGATemp` 在院覆盖率低于 DataCenter 检验（57/124 vs 104/124 乳酸）。
- 代码口径对照：`PARAMETER_CODE_MAP` 只含 `LACTATE/CREA/TBIL/PLT/PF_RATIO` 等 15 指标，无 WBC/PCT/PH/PCO2/PO2 完整血气项目；`clinical-data` 的源集合 `sepsis_clinical_observation` 在两库均不存在；真实检验趋势仅能由 Java 契约返回，未联调（`BLOCKED`）。`lib/workspace-data.ts` 真实模式检验/检查为空，不造数。

---

## R7. 评分覆盖与 SOFA/APACHE II 组件对账（SmartCare `score`）

**方法**：`score` 全量按 `scoreType`、`valid` 聚合；在院 124 通过 `pid=patient._id` 统计各评分覆盖人数；检查 `apacheII`/`sofa` 子文档字段与数值完整度。

- 全量：4,464,341 行；24,215 个 `pid`，匹配 `patient._id` 24,210（99.98%）；时间 2023-07-09T05:00Z ~ 2026-12-10T12:38Z。
- `scoreType` 缺失/null：2,306,895/4,464,341 = 51.67%。
- 主要类型（valid）：`gcsScore` 1,071,530；`painScore` 206,646；`rass` 149,810；`bradenScore` 95,470；`apacheII` 11,852；`sofa` 1,597；`earlyWarningScore` 23,036；`deliriumScore` 47,410。`gcsScore` 子字段 `score,eye,sport,t`；`rass` 数值；`bradenScore` 子项含 `feel/damp/activityAbility/moveAbility/nutritionAbility/frictionAndShear`；`painScore` 子对象（未逐项展开）。
- `apacheII`（`scoreType=apacheII` 且 valid）：11,852 条 / 6,085 人；`totalScore` 数值 11,852/11,852=100%，范围 0~47；时间 2023-08-08~2026-11-16；子项含 `gcs,hr,temp,bp,k,na,ph,rr,wbc,yaji,age` 等（字段存在但不逐一验证与 Dashboard 计算关系）。
- `sofa`（`scoreType=sofa` valid）：1,597 条 / 1,282 人；`total` 数值 1,583/1,597 = 99.12%，范围 0~22，14 条缺失/非数值；时间 2023-12-05~2026-11-09；子项含 `huXi,plt,tbil,xunHuan,cr,gcs,startTime,endTime` 等。
- 在院 124 评分覆盖：

| 在院维度 | SmartCare 覆盖人数 | 覆盖率 |
|---|---:|---:|
| 任意评分（`score` 任一文档） | 124 | 100.00% |
| GCS（`gcsScore`） | 66 | 53.23% |
| RASS | 未在本次在院单列查询（全量 valid 149,810）；真实契约无 RASS 编码 | — |
| 疼痛（painScore） | 全量 valid 206,646；在院未单列 | — |
| Braden | 全量 valid 95,470；在院未单列 | — |
| APACHE II | 19 | 15.32%（21 条） |
| SOFA | 1 | 0.81%（1 条） |
| `bedside.param_score_gcs_obs`（GCS 观测） | 66 | 53.23%（22,984 条） |

- 在院 SOFA 组件来源核对：`score.sofa` 仅 1/124 有历史记录；实时 SOFA 需 6 子项同时刻输入（P/F+呼吸支持、血小板、胆红素、MAP+升压药剂量、GCS、肌酐+24h 尿量）。在院检验可支撑血小板 99/124、胆红素 102/124、肌酐 98/124、PaO₂ 87/124；GCS 66/124；尿量 `param_niaoLiang` 117/124（24h 完整窗待确认）；升压药剂量执行时序无 Dashboard 契约；呼吸支持无观测编码（`deviceBind(type=vent)` 在院仅 53/124 有绑定记录）。**实时 SOFA 六项输入不可能在多数在院患者上同时完整**。
- 代码口径对照：`lib/sofa.ts` 缺失子项不计分、保留 partial/下限、complete 标记，禁止缺失当 0；`mapBackendAssessment` 对 Java `sofa` 恒 null；`lib/workspace-data.ts` 真实模式不造数；APACHE II 在 Dashboard 无计算/接口/页面（`NOT_IMPLEMENTED`）。`score_records` 内 `weaning_assessment` 5,608 条有 `risk_score/severity`，不作为 APACHE II/SOFA 计算输入。

---

## R8. ICU-05 月度质控分母/分子/`pending_review` 对账

**方法**：`icu_monthly_summary` 筛 `indicator in [ICU-05-1h, ICU-05-3h, ICU-05-6h]`，逐字段存在性/数值聚合；区分 `dept_code` 含逗号串的汇总行与干净科室行；按 `period` 核对汇总行与科室行分母/分子；核对 `formal_*` 严格口径字段与零分母违规；对照组 `icu_indicator_detail_cache`、`icu_indicator_exclusion`、`bundle_compliance_daily` 及 DataCenter 质量表。

### R8.1 行级与字段存在性（153 行）

| 指标 | 行数 | `denominator` 行级合计 | `numerator` 行级合计 | `pending_review_count` 行级合计 |
|---|---:|---:|---:|---:|
| ICU-05-1h | 51 | 1,354 | 17 | 687 |
| ICU-05-3h | 51 | 1,354 | 61 | 687 |
| ICU-05-6h | 51 | 1,355 | 68 | 687 |
| **三指标行级相加（仅作字段核对，不能当正式合计）** | **153** | **4,063** | **146** | **2,061** |

> `pending_review_count` 在 1h/3h/6h 各自行级合计均为 687 是因为三个指标来自同一批患者/同源记录，**不能相加当患者数**；行级 4,063 同样含同一期汇总行与科室行重复，不能当正式分母。

- `pending_review_count`：字段出现 84/153 行（54.90%）；>0 78 行（50.98%）；=0 6 行（3.92%）；缺失 69 行（45.10%）。出现行合计 2,061。
- `candidate_den`：出现 84 行，合计 3,978；`raw_den`：出现 86 行，合计 3,978；`raw_num`：出现 86 行，合计 133；`excluded_den`/`excluded_num`：出现 86 行，均为 0。
- `candidate_mode`：出现 84 行，全部为 `active`（其余 null），未发现 `shadow` 或其它模式。
- 严格口径字段 `formal_included_count`/`formal_pending_count`/`formal_excluded_count`/`formal_unknown_count`/`no_history_count`：仅 9/153 行出现（5.88%），全部是 `2026-08`、`2026-09`、`2026-10` × 3 指标的汇总行（`dept_code` 含逗号脏串）：
  - 9 行合计：`formal_included_count=1,680`、`formal_pending_count=657`、`formal_excluded_count=4,881`、`formal_unknown_count=0`、`no_history_count=345`、`raw_candidate_count=2,337`（`268×3 + 259×3 + 252×3`）。
  - 三行示例：`2026-08 1h/3h/6h` 汇总 `raw_cand 268 = inc 192 + pend 76`；`2026-09` `259 = 191 + 68`；`2026-10` `252 = 177 + 75`；这些行 `denominator = formal_included_count`、`pending_review_count = formal_pending_count`。
  - 其余 144/153 行（94.12%）无 `formal_*` 字段，无法从源表确认其 `denominator` 是否已排除 `pending_review`。
- `raw_candidate_count` 全量：出现 84 行，合计 4,635（其中上述 9 行 2,337，其余 75 行 2,298）。

### R8.2 零分母与违规显示 0%

- `denominator=0`：41/153 行（26.80%）。
- 其中 `denominator=0` 且 `value=0` 且 `data_available=true`：**8/153 行（5.23%）**，即源表已把“分母为 0”写成“0%”：
  - `2025-09` 的 `ICU-05-1h`、`ICU-05-3h` 汇总行（2 行）；
  - `2026-11` 的 `3439` 科室行 1h/3h/6h（3 行）；
  - `2026-12` 的 1h/3h/6h 汇总行（3 行）。
- 代码口径对照：`lib/icu05-denominator.ts` 的 `rateOf(denominator=0/null)` 返回 `null` 并抑制；`lib/quality-adapter.ts` 明确“分母 0 不可评估、不显示 0%”；`lib/workspace-data.ts` 不造数。源表这 8 行必须在展示层按 `data_available`/`denominator` 规则抑制并标“不可评估”，不能直接透传 `value`。

### R8.3 汇总行 vs 科室行一致性

- 汇总行（`dept_code` 为 `配置时认真选择正确的科室,3439,...` 逗号串）57/153 行（37.25%）；干净科室编码行 96/153 行（62.75%）。
- 行级 `denominator` 合计：汇总行 3,283、干净科室行 780；两组合计 4,063，不可混加。
- 月度核对（`ICU-05-1h`）：
  - `2026-10`：汇总行 `denominator 177 / numerator 1`（`pending_review_count 75`、`candidate_den 177`、`formal_included 177`、`formal_pending 75`）；科室行 `3439` 99/1（pending 22）、`2927` 35/0（pending 12）；99+35=134 ≠ 177（差 43）。
  - `2026-11`：汇总行 155/2（pending 59、`candidate_den 155`、无 `formal_*`）；`3439` 0/0（value=0、data_available=true）、`2927` 3/0（pending 2）；0+3=3 ≠ 155（差 152）。
  - `2026-12`：仅汇总行 0/0（value=0、data_available=true）。
  - `2026-08`：汇总行 192/2（1h），科室 `3439` 12/0（pending 3）；12 ≠ 192；`2026-09` 汇总 191/0，科室 `3439` 9/0；同样不一致。
- 辅助集合：`icu_indicator_detail_cache` 1,547 行（字段 `_id,code,dept_code,part,period,count,patients,updated_at`），**无 ICU-05 行**（0 条）；`icu_indicator_exclusion` 0 行；`prone_quality_daily` 0 行；`bundle_compliance_daily` 10 行（2026-06-22~2026-12-06；`3439/2927`；`abcdef/vap/clabsi/cauti` 等 Bundle 质控，`overall_score 0~2.5`，非脓毒症 ICU-05，不能替代）。
- DataCenter：`VI_ICU_QUALITY` 66 行 + `VI_ICU_QUALITY1` 13 行，仅 2 个院级指标 `HosShouZhiHuanZheTotalNum`、`HosShouZhiHuanZheTotalChuangRiNum`（2023/2024 年份），**无 ICU 专科/ICU-05 指标**。

**代码口径对照与冲突**：
- `lib/icu05-denominator.ts` 规则：`pending_review` 不进正式分母、单独统计；`not_evaluable`/`missing_data` 独立；分母 0/null 不显示 0%；分项不完整抑制并列出缺失字段；`denominatorIncludesPending=true` 且 pending 未知时不得臆造严格分母。
- `lib/quality-adapter.ts`：新透传 9 字段（`strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion`）优先；旧响应回退按分项区隔；但源表 84 行 `candidate_mode=active` 且 `excluded_den=0`，旧回退会假设“分母含 pending、需要 pendingCompleted 扣减”，而 9 行 `formal_*` 实际显示 `denominator=formal_included_count`（已排除 pending）——两种语义冲突，**必须联调确认上游返回口径**，不能仅按 `candidate_mode=active` 推断。
- 源表无 `ruleVersion` 字段，无法保留规则版本；仅 `updated_at` 可作生成时间。`pending_review_count` 仅 84/153 行存在，其余行无法区分待复核；`ruleVersion`/`denominatorComplete` 均缺失（`BLOCKED`）。
- 9/153 行 `formal_*` 拆分与“pending 不入正式分母”规则一致，可作为正向样本；144/153 行分母口径待上游确认。

---

## R9. ICU-05 患者级 Bundle 542 状态与 `score_records` 对账

**方法**：`score_records` 按 `score_type` 分组；筛 `score_type='sepsis_bundle_tracker'`、`bundle_type='sepsis_hour1_bundle'` 统计状态/`compliant_1h`/`bundle_elements`；并核对模型字段存在量。

### R9.1 Bundle 542 条

- 总量：542 条，211 个患者；时间范围 2026-03-25T13:32:08.320Z ~ 2026-03-31T00:59:39.167Z（仅 7 天）。
- 状态：`overdue_3h` 526 条（526/542=97.05%）、`overdue_1h` 10 条（1.85%）、`pending` 6 条（1.11%）；**无 `pending_review` 状态（0 条）**。
- `compliant_1h`：`false` 536 条（98.89%）、`null` 6 条（1.11%）、`true` **0 条（0.00%）**。即使把 6 条 `pending` 当作 `pending_review` 也不存在；这里 `pending` 是超时计时状态，不是人工待复核状态。
- `bundle_elements`：
  - 首剂抗生素（`first_antibiotic`）`completed`：0/542；
  - 乳酸测定（`lactate_measured`）`completed`：0/542；
  - 血培养（`blood_culture`）`completed`：0/542；
  - 液体复苏（`fluid_resuscitation`）`not_applicable`：542/542（100.00%）。
- 判定：患者级 Hour-1 Bundle 的源表数据仅覆盖 7 天，且所有完成分项为 0、无 `compliant_1h=true`、无 `pending_review`；属于“不完整/不可用于正式完成率统计”，在 SmartCare 数据覆盖率中不计入 ⑮（该功能计为未覆盖），与 `lib/icu05-denominator.ts` 的“分项不全不得显示 0%/不可评估独立”一致。

### R9.2 `score_records` 其它类型与模型字段（7 天切片，仅作参考）

- 全量 34,688 条 / 298 患者（296 匹配 `patient._id`，99.33%）；时间 2026-03-25~2026-03-31。
- 类型 Top：`arc_risk` 10,311；`antimicrobial_pk` 5,881；`weaning_assessment` 5,608；`proactive_management`（active 4,781 + monitoring 60）4,841；`nursing_workload_prediction` 3,501；`nursing_note_signal_analysis` 3,000；`sepsis_bundle_tracker` 542；`nursing_workload_department_summary` 330；`temporal_risk_scanner` 293；`imaging_report_signal_analysis` 290；`palliative_trigger` 61；`digital_twin_snapshot` 8；`multi_agent_mdt_assessment` 8；`clinical_document` 2；`clinical_reasoning_plan` 2；`patient_what_if_simulation` 2 等。
- 模型字段：`model_backend`、`model_available`、`model_path` 各 293 条（均对应 `temporal_risk_scanner` 293 条）；`risk_score` 5,608 条（数值域 0~19，仅 `weaning_assessment`）；`severity` 5,608 条；`prediction_horizon_hours` 3,501 条。
- 判定：这只是 7 天切片中的模型/规则输出片段，无模型特征、版本、性能指标、上线记录；Dashboard `lib/risk-view.ts` 的 `model.prediction` 真实模式恒 null；不能将其计为真实 ML 预测已实现/已接入（`NOT_IMPLEMENTED` / `BLOCKED`）。

---

## R10. 医嘱/护理/置管/CRRT/侵入操作/预警/脓毒症诊断对账

### R10.1 医嘱与执行

| 源集合 | 全量 | 时间范围 | 患者/匹配 | 在院 124 覆盖 | 状态分布（行级） |
|---|---:|---|---|---|---|
| SmartCare `drugExe` | 2,343,852 | 2023-01-31~2026-11-24 | 17,864 `pid`；匹配 17,856（99.96%） | 103/124（83.06%），41,184 条 | finished 2,089,489（89.15%）；invalid 163,352（6.97%）；ready 75,869（3.24%）；working 13,183（0.56%）；paused 1,959（0.08%） |
| SmartCare `nurseOrder` | 357,170 | — | — | — | 护理医嘱（字段/计数实测，未接入） |
| SmartCare `nurseOrderExe` | 4,041,651 | — | — | — | 护理医嘱执行（未接入） |
| DataCenter `VI_ICU_ZYYZ` | 8,562,033 | `orderTime` 2020-10-14~2026-11-16 | 25,083 `pid`；匹配 24,267（96.75%） | **124/124（100%）**，109,035 条（临时 96,864 / 长期 12,171） | 已执行 7,056,611（82.42%）；已停止 1,367,577（15.97%）；已取消 132,290（1.55%）；待审 5,307（0.06%）；审核 230；null 18 |
| DataCenter `VI_ICU_HSZ_YYZXJL` | 3,619,551 | `checkTime` 2023-05-31~2026-11-18 | 24,440 `pid`；匹配 23,660（96.81%） | 123/124（99.19%），51,302 条 | 已执行 2,731,893（75.48%）；未执行 625,759（17.29%）；取消 236,945（6.55%）；结束 20,359（0.56%）；暂停 2,781（0.08%）；null 1,372；其他 442 |

- `ZYYZ` 类型：临时 6,856,900（80.08%）、长期 1,705,115（19.92%）、null 18；`planTime` 8,561,508；`reviewTime` 8,533,886；`stopTime` 2,382,590；`exeMethod` 2,657,306；`orderDoctor` 8,232,420；`orderTime` 8,562,015。
- `ZYYZ` 医嘱名关键词（全量、非执行）：`crrt` 17,945、`intubation`（气管插管）29,119、`tracheostomy`（气管切开）5,463、`cvc`（中心静脉/PICC 等）70,923、`bronch`（纤支镜）27,061、`vent`（通气）102,106、`bloodCulture` 14,798、`lactate` 212,822、`vasoactive` 69,804、`antibiotic` 122,118、`ecmo` 1,425、`iabp` 220、`prone` 934。
- `HSZ_YYZXJL.exeTime` 缺失 698,236/3,619,551 = 19.29%。
- 代码口径对照：`docs/REAL_DATA_MAPPING.md` 明确“医嘱≠执行”，`Intervention` 契约需要 `type/startTime/endTime/dose/doseUnit`；`dose/unit` 为医嘱剂量非执行剂量；`exeTime` 缺失 19.29% 不能当执行时间；Dashboard 无接口/无映射（`NOT_IMPLEMENTED`）；`lib/workspace-data.ts` 真实模式扩展数据为空。

### R10.2 护理记录与提醒

| 源集合 | 全量 | 时间范围 | 患者/匹配 | 在院 124 覆盖 | 备注 |
|---|---:|---|---|---|---|
| `nurseRecords` | 919,337 | 2001-07-20~2027-01-02（含 1 条未来） | 24,218 `pid`；匹配 24,203（99.94%） | 124/124（100%），10,164 条 | `templateName` 为 null 875,811/919,337=95.27% |
| `nurse_reminders` | 220,900 | 2026-03-15~2026-12-05 | — | 124/124（100%），10,801 条 | 类型 top：`NURSE_TURNING_HIGH` 71,910+58,777、`NURSE_PAIN` 14,577、`NURSE_RASS` 9,110+6,415、`NURSE_BPS` 6,692、`NURSE_CPOT` 6,692、`NURSE_GCS` 5,857+5,394、`NURSE_BRADEN` 4,021、`NURSE_CAM_ICU` 3,429 等 |
| `criticalValue` | 14,285 | 2024-04-11~2026-11-16 | — | — | 危急值；未接入 |
| `conventionalWarnRecord` | 8,723 | — | — | — | 传统预警记录；未接入 |

- 代码口径对照：无护理接口/映射（`lib/integration-status.ts` 明确护理记录 `not_implemented`，不编造集合/字段）；`lib/workspace-data.ts` 真实模式不造数；`nurse_reminders` 不是 Java 预警权威，不能替代 `/api/v1/alerts`。

### R10.3 置管、设备、CRRT 与侵入性操作

| 源集合 | 全量 | 时间范围 | 患者/匹配 | 在院 124 覆盖 | 关键分布 |
|---|---:|---|---|---|---|
| `tubeExe` | 76,428 | 2018-12-14~2026-11-16 | 12,987 `pid`；匹配 12,981（99.95%） | 95/124（76.61%），794 条 | 尿管 13,124、动脉导管 7,205、留置针 6,417、气管插管 6,040、胃管 5,982、中心静脉导管 4,220（另 `name=中心静脉管` 1,568，合计 5,788）、气切套管 1,280、透析管 1,168、PICC管 1,016、ECMO 164 |
| `deviceBind` | 5,031 | — | 4,009 `pid`；匹配 4,005（99.90%） | 53/124（42.74%），70 条 | vent 4,780（unBindTime null 52）、monitor 250（null 5）、crrt 1；在院 70 条中 51 条 `unBindTime=null` |
| `deviceOnline` | 364 | — | — | — | 设备在线/床位状态 |
| `deviceCap` | 14,796,259 | — | — | — | 高频设备采集参数；`code` 全集与 Dashboard 契约映射未验证 |
| `prone_session` | 111 | 2026-05-30~2026-11-16 | — | — | 俯卧位会话 |
| DataCenter `VI_ICU_PATOPER` | 5,448 | operStartTime 2006-09-02~2026-11-16；operEndTime 最小 2023-01-24 | 4,740 `pid`；匹配 4,407（92.97%） | 24/124（19.35%），26 条 | 关键词：CRRT/血液净化/透析 5、气管切开 193、纤支镜 13、ECMO 1、气管插管 0、深静脉/中心静脉/PICC 0、俯卧位 0 |

- 判定：**CRRT 专有治疗/剂量/时长数据缺失**：`PATOPER` 仅 5 条 CRRT 关键词、`deviceBind(type=crrt)` 仅 1 条、`ZYYZ` 17,945 条只是医嘱名关键词（不等于执行）；`PATOPER` 亦不能替代 CRRT 治疗记录。Dashboard 无置管/设备/CRRT 接口或映射（`NOT_IMPLEMENTED`），`lib/workspace-data.ts` 真实模式为空。
- 气管插管：`tubeExe` 6,040 条（在院 95/124 范围内的置管记录之一）可作侵入操作线索，但与 `deviceBind(type=vent)` 的在院 53/124 不同源；`PATOPER` 气管插管 0 说明不能用手术表统计气道操作。

### R10.4 预警与脓毒症/感染性休克诊断源

- `alert_records`：8,268 条；2026-11-10~2026-12-06；64 种 `alert_type`；在院 124/124（7,563 条）。
  - Top 类型：`forecast_threshold_breach` 703、`nutrition_start_delay` 647、`liberation_bundle` 632、`integrated_risk_reasoning` 603、`nurse_reminder` 538、`multi_organ_deterioration_trend` 395、`weaning` 350、`vap_bundle_missing` 278、`sofa` 263、`qsofa` 230。
  - 脓毒症/休克相关 7 类共 146 条：`sepsis_bundle_overdue_3h` 50、`septic_shock_escalation` 45、`sepsis_bundle_overdue_1h` 21、`hemorrhagic_shock` 15、`sepsis_escalation` 7、`postop_infection_resurgence` 5、`obstructive_shock_pe` 3。
  - `alert_outcomes` 0 行；`alert_rules` 11 行；`configQualityControl` 12 行；`configScore` 112 行。
- 脓毒症/感染性休克诊断结构化集合（全部陈旧/稀疏，在院 0）：
  - `diseaseDiagnosis` 517 条（2023-08-23~2026-08-25）：`shockDiagnosis` 300、`septicShock` 171、`sepsisShock` 30、`respirator` 8、`vascularInfection` 6、`urinaryTractInfection` 2；在院 0/124。
  - `infectionShock` 97 条（2023-11-20~2024-09-08）；`infectionShockV2` 30 条；在院 0/124。
  - `DanBZYujing` 28,488 条（仅 2023-10-18~2023-10-23 六天；Aki/Sepsis/Vancomycin/MyocardialInfarct 各 7,122 条）。
  - DataCenter `VI_ICU_ZYBR.ruYuanDiagnose` 含脓毒/感染性休克/脓毒症休克关键词 661/25,265 = 2.62%；`VI_ICU_ICD` 匹配相关诊断 121/46,590 = 0.26%。
- 代码口径对照：
  - 预警：`lib/adapters/mapping.ts` 的 `mapSepsisJavaAlerts` 定义 Java `/api/v1/alerts` 到内部契约映射与 `severity→level`、`status→pending/acknowledged/resolved/ignored`；`alert_records` 的 `alert_type`/`lifecycle` 与 Java 预警实体对应未证实，不能直接当 Dashboard 预警已接通。
  - 脓毒症：`lib/sepsis.ts` 需要 `infectionPaired` 与 `suspectedInfectionHour` 才能做培养-抗生素 48h 配对与基线 SOFA 差；源库无结构化培养结果/感染事件时序；`mapBackendAssessment` 的 Java 评估仅 `screeningStatus/qsofa/findings/ruleVersion`，`sofa=null`、无感染确诊；因此 ⑭ 脓毒症/感染性休克识别只能标源库陈旧稀疏 + 真实链路 `BLOCKED`。

---

## R11. 数据时间、未来时间、0 分母、字典/科室编码异常对账

| 异常类别 | 实测（分子/分母） | 明细 | 代码规则/处置 |
|---|---|---|---|
| SmartCare 主表时间滞后 | 审计日 2026-12-25；`bedside` 最新 2026-11-17、`drugExe` 2026-11-24、`score` 2026-12-10 | DataCenter 核心表最新 2026-11-16~18；整体滞后约 31~39 天 | Dashboard 数据时效只按 `asOf` 截面对比，不能把库内最新当“当前”；真实实时 `BLOCKED` |
| `bedside` 未来时间 | 966 条 `time > now`（483 `param_in_day` + 483 `param_out_day`）/62,544,156（0.0015%） | 来自 6 名 `discharged` 患者；最大 2030-11-03T23:00Z；2026-11-18 后共 1,047 条（另 3 条 `param_DabianColor`/`daBianAmount`/`Xingzhuang` 在 2026-12-18） | `mapping.ts` 剔除晚于 `asOf+5min` 的未来时间并计数；不参与汇总 |
| `nurseRecords` 未来时间 | 1 条（最大 2027-01-02）/919,337 | 单条未来记录 | 时间清洗待处理 |
| `VI_ICU_EXAM.collectTime` 异常 | 最小值 2000-01-09 | 早于业务数据起始；`authTime` 正常范围 2024-06-19~2026-11-16 | 适配器对非法/1970 占位剔除；2000 年需额外确认是否业务异常 |
| ICU-05 零分母显示 0% | 8/153 行（5.23%）；全部 `denominator=0` 41/153（26.80%） | 见 R8.2 八行清单 | `lib/icu05-denominator.ts`/`quality-adapter.ts` 分母 0 返回 null、不显示 0%、标不可评估；源表不得直接透传 `value` |
| ICU-05 `pending_review_count` 缺失 | 69/153 行（45.10%）缺失；字段出现 84/153（54.90%） | 字段稀疏；严格口径 144 行无 `formal_*` | 缺分项时不得假设 pending=0 或默认已排除；按分项不完整抑制/说明 |
| ICU-05 脏 `dept_code` | 57/153 行（37.25%）为 `配置时认真选择正确的科室,3439,...` 逗号串 | 汇总行与科室行并存且分母/分子不一致（R8.3） | 不能把汇总行与科室行混加；展示层需识别汇总/科室维度；`department` 1 条占位科室需过滤 |
| DataCenter 科室编码体系 | `VI_ICU_KSXX` 匹配 ICU 科室码 11/1,360（0.81%）；`VI_ICU_YLZ` 0/262（0.00%） | SmartCare 11 个 ICU 科室码 3439/2927/2915/3442/3414/3412/2964/2953/3409/3487/3452；`department` 12 行含 1 条脏值 | 医疗组/科室映射未确认，`BLOCKED`；不能直接用 KSXX/YLZ 做科室/医疗组字典 |
| DataCenter 重复行 | `ZYBR` 2 组 `mrn` 各 2 行（4 行）；`EXAM_ITEM_20261116` 与 `EXAM_ITEM` 表名不同、时间覆盖不同 | ZYBR 去重 `pid/mrn` 25,263；两表不可混用 | 聚合先去重；切表按时间范围选择，不能把 8 天切片当全量 |
| `patient.status` 拼写异常 | `invaild` 1 条、`valid` 1 条（非标准状态） | 在院筛选必须严格 `status='admitted'` | 否则会把 1 条异常状态纳入/漏算；DataCenter 在科 127 比 SmartCare 在院 124 多 3 人（这 3 人在 SmartCare 为 1 条 `invalid` + 2 条 `wait_admitted`） |
| `icu_monthly_summary` 0 分母以外口径缺陷 | `candidate_mode` 只有 `active`（84 行）；`formal_*` 仅 9/153；`ruleVersion` 缺失 153/153 | 9 行 formal 拆分与 84 行 active 回退冲突 | 严格分母模块必须显式确认 `denominatorComplete`/`ruleVersion` 或联调确认；当前 `BLOCKED` |
| 真实路径源集合缺失 | `sepsis_clinical_observation` 在两库均不存在（0） | SmartCare 259 集合、DataCenter 23 集合均无该集合 | Java `clinical-data` 真实观测链路 `BLOCKED`；不得用 `patient-card` 或源库替代冒充 |

---

## 12. 对账结论（可直接引用）

1. **能对上**：在院 124 人两库交集 124/124（100%）；在院床位 124/124 匹配 `configBed`，总占用 124/161=77.02%、空床 37；患者主索引 24,437/25,263=96.73%（反向 100%）；DataCenter 各表 `pid/hisPid` 与 SmartCare 高匹配（92.97%~100%）；在院检验/检查/医嘱/护理/预警覆盖可从源库实测复算。
2. **对不上或需确认**：两库在院口径差 3 人（SmartCare 124 vs DataCenter 127；3 人状态为 1 `invalid`+2 `wait_admitted`）；`icu_monthly_summary` 汇总行与科室行分母/分子不一致（如 2026-10 1h：177 vs 99+35=134；2026-11 1h：155 vs 0+3=3）；84 行 `candidate_mode=active` 与 9 行 `formal_*` 的 pending 口径冲突；`KSXX`/`YLZ` 科室码体系不匹配（11/1,360、0/262）。
3. **有数据但还不够**：ICU-05 患者级 Bundle 542 条仅 7 天且完成元素全 0、`compliant_1h=true` 0、无 `pending_review`，不能计为患者级功能完成；SOFA 实时评分在院仅 1/124 有历史记录、六子项输入不全；APACHE II 仅历史录入 19/124 且 Dashboard 无计算；脓毒症/感染性休克诊断源集合陈旧稀疏、在院 0、无结构化感染事件/培养结果；CRRT 专有治疗/剂量无专有集合（`PATOPER` CRRT 5、插管 0、CVC 0、俯卧位 0）；AI/模型仅 7 天切片且 `prediction` 恒 null。
4. **明确阻断**：Dashboard 真实模式不直连两库；`sepsis_clinical_observation` 缺失；真实后端/quality/agent/实时推送/宿主授权未配置/未联调；源表质量缺陷（8 行零分母 0%、41 行零分母、69 行 `pending_review_count` 缺失、144 行无 `formal_*`、57 行脏 `dept_code`、无 `ruleVersion`）需上游修复或在展示层严格抑制；所有真实端到端结论统一 `BLOCKED`。
5. **不夸大**：源库“存在”不等于 Dashboard“已接入/已计算/已完成”；本报告没有将测试文件计为已运行通过（本轮未运行 `npm test`）；所有比例按实测分子/分母给出，未估算。

## 13. 证据文件

- `C:\Users\29342\AppData\Local\Temp\opencode\icu-audit\`
  - `reconcile.json`（重复、在院对账、床位占用、ICU-05、检验、时间对齐、bundle_compliance_daily）
  - `extra.json`（在院覆盖、参数名、关键床旁 code、明细缓存、月度行）
  - `sc-metrics.json`、`sc-metrics2.json`、`dc-metrics.json`、`db-overview.json`（含未脱敏样本，禁止外传）
  - 本轮补查脚本：`q9.js`、`q10.js`、`q11.js`、`q12.js`、`q13.js`、`q14.js`、`q15.js`、`q16.js`
- 代码：`lib/icu05-denominator.ts`、`lib/quality-adapter.ts`、`lib/sofa.ts`、`lib/sepsis.ts`、`lib/department-stats.ts`、`lib/workspace-data.ts`、`lib/adapters/mapping.ts`、`lib/adapters/index.ts`、`lib/identity.ts`、`lib/risk-view.ts`、`lib/ai-provider.ts`
- 同批报告：`DATABASE_AUDIT_REPORT.md`、`DATABASE_FIELD_MAPPING.md`、`FEATURE_DATA_COVERAGE.md`、`MISSING_FEATURES.md`、`IMPLEMENTATION_ROADMAP.md`
