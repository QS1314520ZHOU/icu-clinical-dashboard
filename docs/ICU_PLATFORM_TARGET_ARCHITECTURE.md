# ICU 平台目标架构

## 分层与模块边界

| 层 | 职责 | 现有落点 |
|---|---|---|
| 展示层 | 总览/工作台/预警/质控/AI 页，只渲染后端结论+证据 | dashboard `app/`+`components/` |
| BFF/患者上下文 | 统一 asOf 截面、身份映射、令牌转发、科室范围透传 | dashboard `app/api/*`、`lib/identity.ts`、`lib/adapters/` |
| 接入层 | SmartCare/HIS/LIS/设备只读接入，源库只读 | Java `integration/ClinicalDataProvider` 实现；quality `db.py` 直读（待收口） |
| 标准化层 | 编码/单位/质量/时效归一，剔除计数 | Java `deterioration/DataQualityService`；dashboard 映射层 dataQuality |
| 业务服务 | 患者/时序/预警复核/交班/质控指标 | Java `application/*`；patient_card service；quality summary |
| 规则引擎 | SOFA/qSOFA/脓毒症/ICU-05/MEWS，版本化三态判定 | Java `sepsis/*`；quality `scoring/*`（规则源，见下） |
| 预测服务 | ML 风险概率（未就绪） | Java `prediction/RiskModelProvider`（Unavailable 实现） |
| AI Agent | 问答/摘要/解释，引用守卫 | Java `ai/*`；dashboard `lib/agent.ts` 接口层 |
| 预警中心 | 生成/去重/升级/处置/审计 | Java `alerting/ScreeningAlertService`+`WorkflowService.reviewAlert` |
| 质控 | 指标分子分母/排除/复核 | quality `summary.py`；Java `quality/Icu05BoardService` |
| 存储 | 临床源 Mongo（只读）、业务 Mongo、审计镜像 | SmartCare Mongo；dashboard 八集合分库 |
| 权限审计 | 角色/科室范围/幂等/乐观锁/审计日志 | Java SecurityConfig/EmbedBearerFilter；dashboard 审计镜像 |

调用关系：浏览器 → dashboard BFF（持令牌）→ Java 临床服务（权威）；
质控页 → BFF 服务端转发 quality（加鉴权审计，浏览器不直连）；
卡片补充 → patient_card。前端不直连任何临床库、不持有密钥。

数据流：源系统 → 接入/标准化（质量标记）→ 规则引擎评估（asOf 截面）→
预警生成/质控聚合 → BFF → 展示；处置回写经幂等键+expectedVersion 到权威服务，
dashboard 只存审计镜像，镜像失败显式暴露。

部署：dashboard 与 Java/quality/patient_card 独立部署、独立扩缩；演示与真实
环境/数据库严格隔离；real 未配置 fail-closed 503。

## 预警 vs 质控
预警是**实时、单患者、可处置**的事件（分钟级，闭环到人）；质控是**周期、群体、
可复核**的指标（月/季，分子分母+人工排除）。同一规则可同时喂两者（如 ICU-05
患者级 Bundle 时间线 vs 科室完成率），但分母口径、时窗、复核流程不同，禁止
用预警计数冒充质控分母，反之亦然。

## 规则预警 vs 模型预警
规则：确定性阈值/组合，输出触发与证据，可解释、可回放，版本即规则版本。
模型：统计学习输出概率/风险分，须有训练数据、验证指标、校准与漂移监控，
版本即模型版本。趋势规则（dashboard `lib/early-warning.ts`）是规则不是模型，
界面必须标注；LLM 给出的分数两者都不是（见 AI_ML_AGENT_ARCHITECTURE.md）。

## 预警统一结构与生命周期
字段：id、patientId/encounterId、kind、severity、status、triggeredAt、asOf、
ruleVersion/engine、evidence[]、missing[]、version、history[]。
生命周期（对齐 Java 现状）：pending → acknowledged → confirmed/rejected/deferred
→ closed；false_positive 为终态之一；升级更新 severity+evidence 保留首次触发时刻；
同 episode 去重（脓毒症按感染 episode、qSOFA 回落≥12h 可复发，演示口径）；
解除须人工动作或明确自动解除规则并记审计；所有流转幂等+乐观锁，非法流转 409。
目标补齐：超时未处置自动升级通知、去重键显式化（patient+kind+episode）。

## ICU-05 规则消费与唯一规则源结论
需求源唯一：icu-quality-dashboard v3 需求文档 + `scoring/bundle_engine.py` +
`config/bundle_rules.py`/`candidate_rules.py`。运行实现两套已分叉
（Java `sepsis/Icu05Rules.java` v3-local，MAP 阈值等本地偏离）。
消费规则：患者级展示用 Java `GET /api/v1/patients/{id}/icu05-bundle` 并显示
ruleVersion；科室正式完成率待 pending_review 分母决策（backlog K-01）与两套
对账后，只消费选定规则服务的结果，**前端不重算分母、不混算两套结果**。
长期：规则版本化发布（版本号+变更说明+金标准病例），另一套对齐或退役。
