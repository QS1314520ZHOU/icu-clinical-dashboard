# 已知问题登记（backlog，不中断本阶段扩展）

严重程度：S1 阻断真实启用 / S2 影响口径正确性 / S3 体验或可维护性。

| ID | 问题 | 程度 | 影响模块 | 修复建议 | 影响本阶段 |
|---|---|---|---|---|---|
| K-01 | ICU-05 pending_review 分母：严格口径已定并落地——quality 本体已改严格分母分项透传（人工排除后 strictDenominator/formalCompleted/formalIncomplete/pendingReview/notEvaluable/dataMissing/rawDenominator/denominatorComplete/ruleVersion，分母 0 完成率 null），dashboard 契约已对齐。剩余：历史预聚合行无严格分项须重建、真实环境联调核对 | S2 | 质控页/ICU-05 | quality 部署新版+重建预聚合后真实联调；此前分项不足完成率抑制 | 是：分项不足时完成率抑制 |
| K-02b | Java K1 窗口已进生产路径（sepsis 5c33ed0）；补液量已按本地探查实证接入护理静脉入量逐时累计（sepsis 661c1ad，输血/胃肠排除、不与执行单标称量叠加、有体重 30ml/kg 无体重 1500ml），3h/6h 量判定可达标/可不足。剩余：入量上游生成口径、源库与快照一致性、真实数据联调未做 | S1 | Bundle 展示/质控 | 现场确认入量口径后真实联调对账 | 是：患者级展示带版本与不可评估状态 |
| K-02 | ICU-05 两套实现分叉（Python 原版 vs Java Icu05Rules v3-local，MAP 65 vs 70、K1 窗未确认 qualityUse=false）；差异表见 CLINICAL_RULES_UNIFICATION.md | S2 | Bundle 展示/质控 | 定唯一规则服务，另一套对齐/退役，版本化发布 | 是：只展示带版本结果不混算 |
| K-03 | 真实联调未做：Java 后端地址/令牌/科室范围未提供，适配器仅 fixture 契约测试 | S1 | 全部真实模式 | 提供环境后按 ARCHITECTURE 迁移路径实测 | 否（演示继续），阻断 real 启用 |
| K-04 | Java 患者视图缺年龄/性别/诊断/责任医生；无 SOFA 自动评分、无升压药剂量/呼吸支持/感染事件时序 | S2 | 工作台页签/本地评分完整性 | 后端扩 Views/接口；此前显示未知 | 是：相关页签降级 |
| K-05 | sepsis-assessment/icu05-bundle 为 GET 带落盘副作用、无 asOf 入参 | S2 | 详情页调用策略 | 后端改 POST/加 asOf；前端按需调用不轮询 | 是：已按此约束设计 |
| K-06 | dashboard Mongo 未真实连通验证（本机无实例） | S1 | 持久化/审计镜像 | 提供可达 Mongo 跑 db:check/seed 验证 | 否，阻断 real 启用 |
| K-07 | 空床床号未接 patient_card config-beds，现按总床位-占用推算 | S3 | 总览 | 接接口后精确显示 | 是：P0 计划项 |
| K-08 | 模型未就绪（models/status 恒 false）、AI 未接 Java ai/ask（仅接口层） | S3 | 风险预测/AI 页 | AI 先接问答；模型按 AI_ML 文档积累 | 是：页面明示不可用 |
| K-09 | quality-dashboard API 未见鉴权；main.py/db.py 单文件数千行 | S2 | 质控转发安全/维护 | 服务端转发+鉴权审计；长期拆分 | 是：禁止浏览器直连 |
| K-10 | patient_card 鉴权未核实、MySQL 用途未深核 | S3 | 卡片补充源 | 联调时核实 | 否 |
| K-11 | alert-system 部署/鉴权/模型可用性未逐项核实；前端多套 token 硬编码 | S3 | 参考复用 | 需要时专项审计 | 否 |
| K-12 | ccap 无真实鉴权/数据适配器，PostgreSQL 与 Mongo 定版冲突 | S3 | 参考复用 | 维持独立，仅借口径 | 否 |
| K-13 | 质控页已建；实时推送框架已建（SSE+DEMO 模拟），真实推送服务未接 | S3 | 页面完整性 | 联调阶段接真实推送契约 | 否 |
| K-14 | encounterId 含特殊字符不可靠、多次入科界面选择器已建（DEMO），真实指定历史住院仍受 Java 接口限制 | S2 | 身份映射/历史查看 | 后端加 encounter 参数 | 否：现行映射已防串数据 |

| K-15 | 全量审计整改（启动/env、API/AI、公式/前端、质控分母、性能竞态文档）已落地代码与测试；残留为外部联调类：真实源库同步新鲜度、宿主授权真机、Java/quality 部署运行与预聚合重建、口径定版与影子对账签字、窄屏真机视觉验收 | S1（外部） | 全部真实模式 | 按 DEPLOYMENT 影子流程验收后才评估启用 real | 是：未验收前禁止正式启用 real |

来源：docs/REUSE_AUDIT.md、ARCHITECTURE.md、JAVA_API.md 未完成项 + 本轮六仓库审计新增 K-01/K-02/K-09。
