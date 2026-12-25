# ICU 数据平台设计

## 数据源与接入方式（不假设全支持 FHIR）
| 源 | 典型数据 | 接入优先序 |
|---|---|---|
| SmartCare（现行） | patient/score/deviceBind、医嘱执行、护理记录 | Mongo 只读（现状：Java integration、quality db.py、patient_card） |
| HIS | 入出转、诊断、医嘱、费用 | HL7 v2 ADT/ORM 或厂商 REST/视图；FHIR 仅在院方确有服务时 |
| LIS | 检验结果/危急值 | HL7 ORU 或 REST 增量；培养结果单独事件流 |
| PACS/RIS | 影像报告结论 | REST/HL7 ORU 只取报告文本与结论，不传影像本体 |
| EMR | 病程/手术/会诊文书 | REST/视图只读；文书证据走 Java notes 通道 |
| 护理系统 | 评估单、液体出入、管路 | REST/视图；尿量逐小时口径对齐 HourlyUrineAssessment |
| VTE 系统 | 评估与预防措施 | REST；patient_card VteAssessmentService 为现行参考 |
| 监护仪/呼吸机/输液泵/血气 | 高频体征、通气参数、泵速、血气 | 设备网关→MQ/WS 推送或厂商接口轮询；波形不进业务库 |

协议适用：HL7 v2 适合 ADT/医嘱/检验事件流；FHIR 适合标准化查询但院内覆盖未核实，
只作可选适配器；REST 适合快照与下钻；WS 适合预警推送（现行用 since 轮询替代）；
MQ 适合设备高频与削峰。**每源先核实实际协议再选适配器，不凭原型假设。**

## 采集与治理
- 标准化：参数编码字典（parameterCode）、单位换算集中一处、未知编码/单位剔除计数。
- 患者关联：统一身份映射（patientId/encounterId/mrn/床号↔内部 id，冲突报错），
  设备-床位-患者绑定带有效期，防串床。
- 去重：源事件 id 幂等键；重复观测取最后一条并计数（现行口径）。
- 迟到/修正：事件时间与接收时间双记；修正以新版本覆盖并留痕，评估用 asOf 截面
  不用未来数据；质控周期内迟到数据触发重算并标注。
- 溯源：每条观测带 source、sourceId、qualityStatus、clinicalUse。
- 断连：源健康探活、数据时效上限（体征 2h/GCS 4h/乳酸 8h 等，见 CLINICAL_RULES.md），
  超时按缺失显示并告警，不沿用陈旧值。
- 质量：valid/unverified/invalid 三级；context_only 不参与评分；质量计数上屏。

## 统一临床数据模型
Patient（人）→ Encounter（住院）→ ICUStay（入科段）→ BedAssignment（床位变更史）；
Department/MedicalGroup（科室/医疗组）；Observation/Vital/Lab（时序观测，含单位质量）；
Medication（医嘱+执行+剂量）、Diagnosis、Procedure、DeviceBinding；
Alert、Assessment（评分/筛查）、Prediction、AuditEvent。
要点：多次住院多 Encounter 并存不串数据；转科/换床只追加区段不改历史；
年龄/性别/入科时间缺失为 null/未知，禁止伪造默认值；展示文本不参与计算。

## 实时监护时序架构
设备网关聚合（分钟级趋势值入时序存储，秒级波形只在网关/床旁留存）→
标准化 → 规则引擎滑动窗评估 → 预警事件 → 推送/轮询。
降采样：原始分钟值保留 72h–7d，小时聚合长期保留；查询统一 asOf 截面+分页+并发上限。

## 存储选型对比（结合现状不无必要增库）
| 库 | 适合 | 现状 |
|---|---|---|
| MongoDB | 文档型临床快照/观测/证据、与 SmartCare 同栈 | **主选**：源库+dashboard 业务库 |
| MySQL | 关系型配置/字典/报表 | patient_card 已用（DeptOverview），保留不扩 |
| PostgreSQL | 强事务/多租户 | 仅 ccap 使用，与定版冲突，不引入 |
| TimescaleDB | PG 上时序 | 无 PG 前提，不引入 |
| InfluxDB | 高频设备时序 | 设备分钟值量级 Mongo 索引可承受，量级证伪后再评估 |

结论：Mongo 为主 + 既有 MySQL 保留；新增库须有量级/查询证据并单独立项。
