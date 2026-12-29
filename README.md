# ICU 临床监护仪表盘

ICU 智能监护与临床决策支持平台总控任务的仪表盘项目：
多床位风险总览 + 单患者详情 + SOFA/qSOFA + 脓毒症预警证据链 +
趋势早期预警 + 时间回放。Next.js（App Router）+ TypeScript + Tailwind CSS。
架构与复用决策见 `docs/ARCHITECTURE.md`、`docs/REUSE_AUDIT.md`，
临床口径见 `docs/CLINICAL_RULES.md`。

> **边界**：演示模式数据为确定性模拟种子，**不是真实患者数据**；
> 评分与预警为规则评估（非机器学习模型），真实模式须经医院接口联调后方可临床使用。

## 快速启动（演示模式，MongoDB 可选）

> 生产形态：sepsis Java 后端 jar + dashboard **单部署包、一个对外端口**对外跑真实数据，不依赖 quality Python 服务（ICU-05 并入
> Java，`GET /api/v1/quality/icu05-summary?days=`）。见
> `docs/DEPLOYMENT.md`。以下 dashboard 单独启动仅开发/联调用。

```bash
npm ci  # 需 Node >=22.24（见 .nvmrc）
npm run dev        # http://localhost:3000
npm run build && npm run start:single   # standalone 单进程（PORT 默认 3000）
# 或 scripts/start-single.sh / scripts/start-single.ps1（一键检查+构建+启动）
npm test
```

数据库定版 **MongoDB**（官方 Node driver）。配置 `MONGODB_URI` 后，
演示预警生成/升级/处置/审计写入演示库（默认 `icu_dashboard_demo`）；
未配置时保留本地文件 `data/alerts.json`（`ALERT_STORE_PATH` 可改），
顶栏与 `/api/datasource` 会标明「本地文件」。配置了但连不上时明确报错，
不降级到文件或内存。真实模式默认库 `icu_dashboard` 只存本系统审计镜像，
预警处置权威仍在 Java 后端，镜像失败会显式暴露。

```bash
npm run db:check       # 连通性检查（未配置明确提示、非零退出）
npm run db:indexes     # 按 lib/mongo-schema.ts 建索引
DATA_MODE=demo npm run db:seed-demo -- --confirm-demo  # 显式写演示种子到演示库
```

## 数据源模式（严格隔离）

| 环境变量 | 说明 |
| --- | --- |
| `DATA_MODE=demo`（须显式声明；未设置默认 demo 并警告） | 模拟种子，界面标注「演示数据」；单包另需 `DEMO_MODE`/`CLINICAL_SOURCE_MODE` 与之同切一致 |
| `DATA_MODE=real` | 只走真实后端适配器；未配置/连接失败明确报错，**禁止回退演示数据** |
| `CLINICAL_API_BASE_URL` | 真实模式必填，Java 后端地址；单包部署填本机地址 |
| `CLINICAL_API_TOKEN` | real+sepsis-java 必填，Bearer 鉴权头（Java 全接口需认证） |
| `CLINICAL_DEPT_CODE` | 本部署科室编码（宿主授权比对基准，非前端可选范围），real 必填 |
| `PORT` / `HOSTNAME` | dashboard 端口/监听地址，默认 3000 / 0.0.0.0 |
| `CLINICAL_API_KIND=sepsis-java` | 单包部署显式设此值：icu-sepsis-intelligence Java 后端 `/api/v1` 同源；`patient-card`/`clinical` 仅显式配置时兼容 |
| `QUALITY_DAYS` | 可选，ICU-05 汇总天数（Java 内算 `icu05-summary?days=`，同址同令牌），默认 7；旧 `QUALITY_API_*` 不再需要 |
| `CLINICAL_API_TIMEOUT_MS` | 后端请求超时，默认 8000 |
| `AI_ENABLED` / `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | AI LLM（OpenAI 兼容，默认关）：`AI_ENABLED=true` 后三项必填，缺项明确未开通；key 只走环境变量。公网 `AI_BASE_URL` 默认拒绝，须院方批准后设 `AI_ALLOW_EXTERNAL_ENDPOINT=true`，内网/回环放行 |
| `AI_TIMEOUT_MS` | AI 调用超时，默认 30000 |
| `AGENT_API_BASE_URL` / `AGENT_API_TOKEN` | 旧临床 AI Agent 路径（AI 未启用时兼容），未配置时禁用、不生成假结果 |
| `MONGODB_URI` | MongoDB 连接串；必填才启用，不回显到日志/API |
| `MONGODB_DB` | 可选，覆盖当前模式库名 |
| `MONGODB_DEMO_DB` / `MONGODB_REAL_DB` | 可选，分别覆盖演示/真实库名；两者相同直接报配置错误 |
| `MONGODB_TIMEOUT_MS` | 可选，连接超时，默认 5000 |

顶栏与 `GET /api/datasource` 显示当前数据源状态（不回显地址与密钥）。

## 功能

| 页面 | 内容 |
| --- | --- |
| `/` 床位总览 | patient_card 卡片骨架（床号/姓名/入科天数、头像性别年龄、详情列表、底部标签行、空床形态）；生命体征只突出异常，正常退为一行灰字；风险筛选与排序 |
| `/patients/[id]` | 趋势图、SOFA 六子项依据、qSOFA、早期预警趋势信号、干预时间线、预警证据、缺失/过期标注 |
| `/alerts` | 预警列表、状态筛选、确认/处置/忽略（演示写 Mongo/本地文件，真实回写后端并镜像审计） |
| `/replay` | 播放/暂停/倍速/拖动，评分按回放时刻重算 |
| `/nutrition` `/respiratory` | 营养与呼吸治疗（指南流程、计算口径、AI 核查草稿） |
| `/quality` `/department` `/timeline` | ICU-05 质控（Java 内算）、科室分析、时间轴 |

API：`/api/patients?asOf&page&size`、`/api/patients/[id]?asOf`、
`.../observations?code&from&to&fromTime&toTime&granularity=hour|2h|6h`、
`.../scores?asOf`、`/api/alerts?asOf&page&size&alertId&patientId`、
`GET/PATCH /api/alerts/[id]`（处置人只认宿主上下文，状态机防重开）、
`/api/quality`、`/api/department`、`/api/data-quality`、`/api/risk`、
`/api/timeline`、`/api/replay`、`/api/realtime/stream`、
`/api/host/session`、`/api/host/permission`、
`/api/health`、`/api/datasource`、`/api/agent`、`/api/ai/features`
（AI 嵌入工作流：病情摘要/交班/查房/预警解释/检验解读/自然语言查询及营养呼吸核查，
草稿待人工审核，数字以系统事实为准、校验失败回退模板）。真实模式全科快照用统一
绝对时间 `asOf` 截面（未传用当前时刻），演示回放保留相对小时。
参数非法返回 400，上游 401/403/404 统一映射 502（不冒充本系统未授权/不存在）、409/503 保留语义，
真实数据源不可用返回 503 且禁止回退演示数据。
Java 后端接口核对见 `docs/JAVA_API.md`；真实模式正式脓毒症判定
只认 Java 后端评估，本地规则仅演示/回放参考，模型未就绪显示不可用。

## 真实模式待医院提供的接口清单

当前**没有医院接口或脱敏数据，未做真实联调**；适配器已用契约测试 +
脱敏结构 fixture 验证（`tests/adapter-contract.test.ts`，非真实联调）。
联调需要后端提供（优先在现有 Java 服务上补齐，见架构文档）：

1. `GET /api/clinical/dataset?deptCode=`：在科患者、住院、时序观测、干预
   （字段契约见 `lib/adapters/mapping.ts`），含 `vasoKnown`/`ventilationKnown`
   声明药物与呼吸支持记录是否完整；
2. `GET /api/clinical/alerts` 与 `PATCH /api/clinical/alerts/{id}`：
   持久化预警列表与处置回写（含审计）；
3. 鉴权方式确认（token 来源、科室可见范围、RBAC）；
4. 患者身份映射确认：SmartCare `patient._id`/`mrn`/`hisBed` 与本系统标识对应关系；
5. 时序数据口径：生命体征/检验/尿量/血管活性药剂量/培养与抗生素事件的
   集合与字段、单位、采样频率、缺失语义（未用 vs 未知）；
6. 或先以 `CLINICAL_API_KIND=patient-card` 接 patient_card
   `GET /api/patients/dashboard/{deptCode}` 拿真实卡片字段（无时序）。

## 目录

```
app/            页面与 API 路由
components/     总览卡片（patient_card 骨架）、预警表、回放、趋势图
lib/
  clinical-engine.ts  快照/预警生成引擎（演示与真实共用）
  sofa.ts sepsis.ts infection.ts early-warning.ts  评分与规则纯函数
  adapters/     演示/真实适配器与字段映射
  datasource.ts 数据源模式与状态（严格隔离）
  identity.ts   患者身份映射与冲突检测
  mongo.ts mongo-schema.ts mongo-repository.ts  MongoDB 连接/集合索引/仓储
  alert-store.ts 未配置 Mongo 时的本地文件预警存储
  agent.ts      临床 AI Agent 接口层（未配置禁用）
  seed.ts repository.ts  演示种子与仓储
docs/           ARCHITECTURE / REUSE_AUDIT / CLINICAL_RULES / JAVA_API
scripts/        db:check / db:indexes / db:seed-demo / MIMIC 导入
tests/          评分边界、临床回归、适配器契约测试
```

## 已知限制

- 未接真实医院接口，未做真实联调；真实模式只有适配器与契约测试，
  影子对账签字前不得正式启用 `DATA_MODE=real`（见 DEPLOYMENT）。
- AI 未开通是合法状态：真实模式 AI 功能明确报错不生成模板冒充；
  旧 Agent 路径仅支持问答，AI 功能草稿须 `AI_*` 大模型。
- MongoDB 已接入代码与契约测试，但尚无真实 Mongo 实例做连通验证；
  未配置时演示预警落盘本地文件。
- 趋势图为自定义 SVG，未做缩放/十字线。

## MongoDB 集合

`patients`、`icu_stays`、`observations`、`interventions`、`scores`、
`alerts`、`alert_audit`、`identity_mappings`。字段、唯一键与索引集中在
`lib/mongo-schema.ts`；预警处置用 `{_id, version}` 条件更新防并发覆盖。
模拟种子默认不自动写库；`db:seed-demo` 与 MIMIC 导入 `--mongo` 都只允许
写演示库，禁止写 real 库。
