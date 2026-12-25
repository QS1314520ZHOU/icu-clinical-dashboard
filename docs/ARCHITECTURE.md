# 架构定版（第二轮定版，第三轮补齐）

## 结论

**Next.js 独立前端 + 复用 icu-sepsis-intelligence Java 后端服务**，
patient_card 作为卡片字段补充源；不重写现有项目，不新建第二套后端。
演示模式保留模拟种子，与真实模式严格隔离。

## 备选对比

| 方案 | 优点 | 缺点 | 结论 |
| --- | --- | --- | --- |
| Next.js 前端 + Java 后端（sepsis） | 已有患者/时序/预警/AI/模型接口与角色鉴权；SmartCare 数据已在后端收口；预警已持久化 | 患者视图脱敏字段少；血管活性药剂量/呼吸支持时序未核实；需联调鉴权 | **采用** |
| Next.js 全栈自建后端 | 契约自定、开发快 | 重复开发已有接口与数据接入；直连临床库风险；双份规则 | 不采用（仅保留数据集契约作兜底） |
| 接 icu-alert-system Python | 预警引擎规模大 | 与 Java 功能重叠；部署/鉴权/口径未核实；三处评分并存 | 不采用，仅参考 |
| 只接 patient_card | 卡片字段全、骨架现成 | 无时序观测，评分无法计算；鉴权联调项 | 作补充模式，不作主后端 |

## 边界

- **谁算评分**：演示/回放由本系统临床引擎算（`lib/clinical-engine.ts`，
  口径见 CLINICAL_RULES.md）。真实模式正式脓毒症判定只认 Java 后端
  `sepsis-assessment`（详情页展示后端评分/规则版本/评估时间/证据），
  ICU-05 Bundle 与 ward-priority 同样以后端为准；本地 SOFA/趋势规则
  只作参考并明确标注非正式、非机器学习，禁止双判定。模型状态以
  `models/status` 为准，未就绪显示不可用。接口核对见 `docs/JAVA_API.md`。
- **统一时间轴**：真实模式全科快照用统一绝对时间 asOf 截面
  （API `asOf` 参数，未传用当前时刻），禁止把不同患者入科后相同
  小时数当同一时间点；演示回放保留相对小时。入科时间未知者
  不参与住院时长计算，观测按绝对时间截面过滤。
- **谁存预警**：真实模式预警权威在 Java 后端，处置经
  `POST /api/v1/alerts/{id}/review` 回写（DOCTOR 角色、幂等键、乐观锁）；
  本系统 MongoDB（real 库）只存审计镜像，镜像失败显式暴露、不冒充一致。
  演示模式配置 Mongo 时预警/审计写演示库，未配置时落盘
  `data/alerts.json`。演示与真实分库，禁止同库混用。
- **身份/鉴权**：前端服务端持 `CLINICAL_API_TOKEN` 转发 Bearer，
  浏览器不直连后端、不持有密钥。患者身份映射见 `lib/identity.ts`：
  外部 patientId/encounterId/mrn/床号 ↔ 本系统 id，冲突明确报错。
  科室可见范围与 RBAC 以 Java 后端为准，前端不自创权限。
- **数据隔离**：`DATA_MODE=demo|real`；real 未配置/失败返回 503 与
  明确空状态，禁止回退种子；顶栏与 `/api/datasource` 显示状态。
- **AI**：`lib/agent.ts` 接口层；下一步接 Java `POST /api/v1/patients/{id}/ai/ask`。
  未配置时禁用，规则解释标注为规则，不冒充 AI/模型。

## 本轮已落地

- 适配器 `lib/adapters/`：Demo / Http（sepsis-java、patient-card、clinical 三种 kind），
  字段映射与契约测试（fixture，非真实联调）。
- 临床引擎与规则修复、趋势早期预警、预警持久化与审计。
- patient_card 卡片骨架总览、空床形态、本地头像资源。

## 迁移路径

1. 联调 Java 后端：确认部署地址、token 来源、科室范围；
   `DATA_MODE=real CLINICAL_API_KIND=sepsis-java` 实测患者/时序/预警/处置。
2. 补齐字段：年龄/性别/诊断、血管活性药剂量、呼吸支持、培养/抗生素事件
   的时序接口或在 Java 后端扩 Views；在此之前相关子项按未知/不完整显示。
3. 判定权威切换：详情页接入 sepsis-assessment 与 ward-priority，
   前端规则与后端结果并排核对一轮后以后端为准。
4. AI 接入：AgentClient 改调 Java ai/ask，带引用展示。
5. 质控页：服务端转发 survey-form 指标明细三接口并加鉴权审计。
6. 实时提示：移植 surgery-mobile since 轮询协议做预警角标。
7. 本系统自有持久化（预警审计、身份映射、评分快照）用 MongoDB，
   不与 Java 后端重复存临床权威数据。

## 数据库定版：MongoDB

2026-12-25 定版弃用原关系型方案，改用官方 `mongodb` Node driver。理由：

- 与 icu-sepsis-intelligence Java 后端、patient_card 的 SmartCare Mongo 同栈，
  字段与集合口径更容易对齐；
- 观测时序、预警证据、评分快照、处置历史天然是文档模型，子文档直接存，
  不必拆关系表再拼 JSON；
- 演示/真实分库隔离（默认 `icu_dashboard_demo` / `icu_dashboard`），
  配置校验禁止两模式指向同一库。

集合：`patients`、`icu_stays`、`observations`、`interventions`、`scores`、
`alerts`、`alert_audit`、`identity_mappings`，定义与索引见
`lib/mongo-schema.ts`，连接管理见 `lib/mongo.ts`，仓储见
`lib/mongo-repository.ts`。配置 `MONGODB_URI` 后连接失败明确报错，
不降级到本地文件或内存；未配置时演示保留本地文件并在状态中标明。
连接串与密码不进入日志、API 响应与文档示例真实值。
