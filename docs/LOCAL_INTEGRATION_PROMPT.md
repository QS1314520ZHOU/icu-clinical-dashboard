# 本地联调提示词（复制给本地 AI）

> 用途：icu-clinical-dashboard 落地医院的本地/现场联调。能修的代码问题已在云端修完（见下方基线），剩余为需要真实库/真实服务访问（B 类）与医院现场决策（C 类）事项。把「提示词正文」整段复制给能访问医院内网环境的本地 AI 执行；地址、账号、令牌由本地环境提供，不得写回仓库或聊天明文。

## 分类总览（M1–M21）

| 类 | 含义 | 编号 |
|---|---|---|
| A 代码可修（已完成） | 本机可改可测，云端已实施推送 | M3 防御、M4/M16 代码侧、M5/M20 时间新鲜度、M6/M11/M13/M15 缺失显不足、M12 防回归、M2 读取层配置化与逐源状态、部署自检、M21 测试运行 |
| B 需本地联调 | 有真实库/服务访问的本地 AI 可做 | M1、M2 编码全集、M3 重建验收、M5 同步 SLA、M6 输入来源、M9–M15 接口字段、M19、M20 脱敏验证、M21 契约回放 |
| C 需现场决策 | 口径/授权/部署由医院或 Qin 定版 | M4 在院口径、M7 质控权威源、M8 APACHE 归属、M16 科室映射与床位口径、M17/M18 AI/ML 选型、部署与账号、ICU-05 active/shadow 切换 |

---

## 提示词正文（从这里开始复制）

你负责 ICU Clinical Dashboard 落地医院的本地联调。先读三仓最新代码与 dashboard/docs 六份审计报告（DATABASE_AUDIT_REPORT、DATABASE_FIELD_MAPPING、FEATURE_DATA_COVERAGE、DATA_RECONCILIATION_REPORT、MISSING_FEATURES、IMPLEMENTATION_ROADMAP）及 DEPLOYMENT.md、HOST_AUTH_MATRIX.md、SSR_DATA_SECURITY.md，再动手。

### 基线（云端已完成，不要重做）

- dashboard main `3c1c0d6`：M3 质控防御（脏 dept_code/零分母违规/无 formal_*/无 ruleVersion 抑制完成率）、未来与异常时间剔除计数、新鲜度标识、在院状态行过滤计数、脏科室标未知、GCS/RASS/疼痛/Braden 缺失显未知、CRRT/脓毒症未接入明示、`/api/health` 配置自检、部署文档；319/319 测试。
- quality master `d244cdf`：预聚合出口防御，分项不全/脏行/无 ruleVersion 时完成率 null 明示状态，写入侧分母 0 写 null；398 passed。注意：历史未重建行完成率显未知是预期防御，靠你重建恢复。
- sepsis-intelligence main `75eab03`（后端）：clinical-data 读取层直读真实集合（SmartCare patient/bedside/score/bGATemp/configParam、DataCenter 检验明细），集合名配置化，逐源状态 sources[]、未来/无效时间剔除计数、数据新鲜度透传，SOFA partial 标注，icu05-bundle 形状；新增 21 个 Java 测试**未运行**（云端无 JDK/Maven），你必须先 `mvn test` 复跑（可 `-Dfrontend.skip=true`），失败先修再联调。`sepsis_clinical_observation` 只是 demo 种子集合，不是真实源。

### 硬约束（违反即停）

1. 只读优先：对 SmartCare/DataCenter 只做只读查询与聚合；任何写库、改配置、重建预聚合，先列计划经人确认，备份后执行，记录回滚方式。
2. 脱敏：报告与日志只出聚合计数、字段名、编码全集；禁止输出姓名、住院号、证件号、电话、地址、医生姓名等 PII；抽样核对在本地完成，不外传明细。
3. 不写生产业务数据；不启用 `DATA_MODE=real` 直到验收清单全过并经人确认；演示数据不得冒充真实。
4. 副作用接口禁调：Java 评估类 GET 有落盘预警副作用，未经确认不得对真实患者批量调用；先用授权测试患者单例验证。
5. 令牌与连接串只走本地环境变量/安全存储，不进代码、文档、日志、聊天；报告里只写变量名与是否配置。
6. 临床定版不改：ICU-05 pending_review 不进正式分母单独统计、不可评估/缺失单列、分母 0 或分项不全完成率 null 不显 0%、原始/正式分母分开、ruleVersion 保留；K1 窗口 [max(T0-2h,入院),T0+1h] 最高乳酸≥2；补液量认护理静脉入量逐时累计（sepsis 661c1ad，输血/胃肠排除、不与执行单标称量叠加）、医嘱量≠执行量、缺失≠0；缺失≠正常/阴性；规则评估不包装成 ML；AI 仅辅助、人工审核、不自动医嘱。
7. 不编造字段/编码/口径：查不到就标 BLOCKED 并写清缺什么、找谁确认，不许猜。
8. 宿主架构不改：iframe + postMessage 宿主授权，不做 SSO/独立登录/自建用户角色；后端逐请求验令牌，GET 按科室范围，令牌只走请求头。

### B 类任务（逐项做，逐项验收）

**B1 三服务部署与探活**：按 DEPLOYMENT.md 内网部署 Java、quality、dashboard（只读账号、最小权限）。验收：`/api/health` 必填齐全、`/api/datasource` 逐域 connected、real 未配置时拒绝不回退演示；记录各服务版本与提交号。

**B2 Java 测试与 clinical-data 编码全集**：先 mvn test 全过。用授权测试患者调 clinical-data，核对返回编码全集：CREA/TBIL/PLT/PF_RATIO/URINE_OUTPUT/FIO2 是否真实返回；DataCenter 检验 itemCode 精确拼写全集（PLT/platelet/TBIL/sCr/CREA/Cr/KWSCR、乳酸正则）、各编码单位、resultStatus 取值与有效判定；两检验集合是否同管道、日期快照集合更新节奏（快照换名须改 `SOURCE_LAB_DETAIL_COLLECTIONS` 配置）。验收：编码清单表（编码/单位/来源集合/在院覆盖人数），无据编码明确标不可用。

**B3 尿量与氧疗口径**：`param_urine` 是否存在；`param_niaoLiang` 时间桶/累计/瞬时语义与单位；`param_FiO2` 与 `param_XiYangNongdu` 优先级与单位；`score.gcsScore` 顶层 total 是否存在。验收：每项给出只读聚合证据（计数/分布），口径确认后才改映射，未确认保持现状标注。

**B4 quality 重建与严格口径验收**：部署严格分母版后重建预聚合（先备份、经人确认）。验收：新透传 9 字段实际返回；历史行完成率恢复且分项齐全；8 行零分母违规重建后 value=null 不显 0%；57 行脏 dept_code 清理后汇总键干净；pending 单列数字与源表对账；ruleVersion 与统计时间范围来源明确；quality 前端对 value=null/unknown 展示正常。

**B5 宿主 iframe 联调**：origin 白名单、grant 校验接口、科室范围防越权（改 deptCode/患者 ID 被拒）、患者/stay 限定、过期撤销清空、SSR HTML/RSC 无患者数据复验。验收：逐项实测记录（状态码），无令牌 401、越权 403。

**B6 新鲜度与时间清洗对账**：源库同步 SLA 确认并补齐至当前；未来时间 966 条类、异常早时间、脏 dept_code、status 拼写（invaild/valid）的清洗责任方与计数对账；dashboard 新鲜度标识与实际滞后一致。验收：各集合最新时间表、剔除计数与源库聚合一致。

**B7 SOFA 输入来源**：呼吸支持权威来源（设备绑定覆盖仅 53/124 不足）、升压药实际剂量与执行时序、24h 尿量完整窗、补液实际执行量字段（集合/字段名/语义，确认后只改读取层）。验收：每项来源字段与在院覆盖，缺失时页面显 partial/资料不足不显正常。

**B8 出入量口径**：patient-card io* 24h 汇总口径确认（窗口、单位、累计语义）；确认后只做 24h 汇总展示，禁止拆小时时序。未确认保持未接入。

**B9 评分与专科数据接口**：RASS/疼痛/Braden 编码与接口、APACHE II 来源口径、CRRT 专有治疗数据源、脓毒症/感染性休克结构化事件与培养-抗生素配对、ICU-05 患者级 Bundle 真实返回。验收：有源的给出字段映射与覆盖，无源的标 BLOCKED 不造数。

**B10 实时与回放**：实时推送服务（WebSocket/SSE）事件契约与接入验收（未授权不建流、断线重连、去重）；真实历史 stay/回放接口能力确认。无推送服务则保持未接入明示，不许轮询冒充。

**B11 脱敏与权限验收**：上游 DTO/日志/缓存最小必要字段抽样、PII 不出接口、只读账号权限实测（listCollections 无权限时 sources 状态为 unknown 属预期）、令牌最小权限。验收：抽样方法与结果（只报计数）。

**B12 影子运行对账**：单科室只读影子运行，与现有系统逐项对账：在院人数、床位、生命体征、评分、预警、质控分母。验收：对账表（我方数字/现有系统数字/差异/原因），差异未解释清不得启用 real。

### C 类决策清单（不要自行定版，逐项请人确认并记录结论与确认人）

1. 在院权威口径：SmartCare 124 vs DataCenter 127 的 3 人归属、同步时效责任。
2. 科室/医疗组编码映射表；床位实时状态来源；流量指标口径（入科/转入/转出/出科）。
3. ICU-05 candidate_mode active/shadow 正式切换时点；历史完成率抑制展示的业务接受。
4. quality 科室为空时硬编码兜底编码保留还是改明确报错。
5. APACHE II 计算归属（后端统一还是历史录入展示）；检验/检查/医嘱/护理/设备接口建设优先级。
6. 日期快照检验集合长期策略（定期换名改配置 vs 上游稳定全量集合）。
7. clinical-data 新增 sources/计数/新鲜度字段是否同步 dashboard 契约展示。
8. 升压药无记录与未用药无法区分时，循环 SOFA 是否显式 unknown（临床定版）。
9. AI Agent/ML 模型选型、影子验证与人工审核流程；真实推送服务建设责任。
10. 部署拓扑、只读账号开通、令牌发放与轮换、PII 脱敏验收标准、启用 real 的最终批准人。

### 回传报告格式

按 B1–B12 逐项：状态（通过/阻塞/部分）、证据（聚合数字、状态码、提交号）、阻塞原因与需谁提供什么。附：三服务版本与提交号、mvn test 与各仓测试结果、对账表、C 类逐项结论或待确认、是否可安全启用 DATA_MODE=real 的明确结论与前置条件。不得虚报：未联调写未联调，源库有数据不等于已接入，结构完成不等于端到端完成。

## 提示词正文结束
