# 部署说明（Java 后端 + dashboard 单部署包）

口径：本文件只描述部署形态与验收步骤，不含任何真实地址、账号或令牌。
真实值只经部署环境变量注入（dashboard 侧见 `.env.example`，源库连接
在 Java 侧配置），禁止写入仓库。**当前未做真实联调**：单包打包与
Java 新接口均须在医院环境实际验证后才可启用真实模式。

## 拓扑：一个部署包、一个对外端口

生产部署只有一个部署包：sepsis Java 后端 jar + dashboard 前端
（Next.js standalone）同包，`start.sh`/`start.ps1` 一条命令启动，
浏览器只访问 dashboard 端口（默认 3000，唯一对外端口），Java 仅
本机回环 8081 被 dashboard 服务端调用、不对外开放。
**不依赖 quality Python 服务**。dashboard 是 Next.js 服务端应用
（API 路由/宿主授权/AI 在服务端），无法静态化塞进 jar，故单包内
为 jar + standalone 两进程、一个对外端口，不冒充单进程。

| 组成 | 角色 |
|---|---|
| Java 后端 jar（icu-sepsis-intelligence） | 回环 8081：直连源库只读；评估/SOFA/Bundle/ICU-05 在 Java 内计算 |
| dashboard（本仓 standalone 构建产物） | 对外唯一端口 3000：页面/API/宿主授权/AI，iframe 嵌入宿主 |
| 源库 SmartCare/DataCenter MongoDB | Java 侧只读账号直连；连接串与账号只在 Java 侧环境变量，不进本仓 |
| 本系统自有 MongoDB（可选） | 预警处置审计镜像；demo/real 分库，禁止同库混用 |
| AI LLM（可选） | OpenAI 兼容接口（院内部署优先），默认关 |

- ICU-05 质控已并入 Java：`GET /api/v1/quality/icu05-summary?days=`
  （与 `CLINICAL_API_BASE_URL` 同址同令牌，`QUALITY_DAYS` 默认 7），
  严格分母（pending_review 不进正式分母、单独统计），不再需要
  icu-quality-dashboard 服务；dashboard 侧 `QUALITY_*` 仅旧服务
  兼容可选，未配置即走 Java 内算。
- dashboard 侧 `CLINICAL_API_KIND=sepsis-java`，`CLINICAL_API_BASE_URL`
  为本机回环地址（Java 8081，仅 dashboard 服务端调用）；旧 `clinical` /
  `patient-card` 类型仅显式配置时兼容，单包部署不使用。
- dashboard 单独启动（`scripts/start-single.sh` / `.ps1`、
  `npm run start:single`）仅开发/联调用，不是生产形态。

## 账号与权限

- 源库账号一律只读，由 Java 侧持有并注入环境变量；dashboard 不
  直连源库、不持有源库连接串。令牌只走环境变量与请求头，
  不进 URL/日志/仓库。
- 本系统不独立登录、不自建用户/角色/科室权限：身份与权限由宿主
  确认，`HOST_ALLOWED_ORIGINS` 精确白名单 + `HOST_AUTH_VERIFY_URL`
  服务端校验；未配置时真实模式拒绝宿主授权与写操作。
- `CLINICAL_DEPT_CODE` 为本部署科室编码（宿主授权比对基准，
  非前端可选范围），real 模式所有后端类型必填，必须是干净科室
  编码，占位/脏科室串启动自检与运行时均拒绝；科室口径须书面确认。
- `CLINICAL_API_TOKEN` 在 real+sepsis-java 必填（Java `/api/**`
  全需认证）；缺失或错误时探活 401/403，健康检查判不可用不假健康。
- AI key 只走环境变量 `AI_API_KEY`，不进仓库/日志/前端；公网
  `AI_BASE_URL` 默认拒绝（患者事实不得默认出院），确需外部服务须
  院方批准后设置 `AI_ALLOW_EXTERNAL_ENDPOINT=true`，内网/回环放行。
  喂模型只喂脱敏事实，输出数字校验失败回退模板、草稿待人工审核。

## 环境变量清单（dashboard 侧）

完整清单与注释见 `.env.example`（与代码读取一一对应，测试防漂移）。

| 变量 | 必填 | 说明 |
|---|---|---|
| `DATA_MODE` | 是（须显式） | `demo`/`real`；未设置默认 demo 并警告，不算部署声明；real 前置条件见文末 |
| `DEMO_MODE` / `CLINICAL_SOURCE_MODE` | 单包是 | Java 侧模式，须与 DATA_MODE 一致：demo↔`true`+`demo`，real↔`false`+`smartcare`，不一致启动报错 |
| `PORT` / `HOSTNAME` | 否 | dashboard 端口（默认 3000，不得 8081）/ 监听地址（默认 0.0.0.0） |
| `CLINICAL_API_KIND` | real | 单包部署显式设 `sepsis-java` |
| `CLINICAL_API_BASE_URL` | real | Java 后端地址；同源部署填本机地址 |
| `CLINICAL_API_TOKEN` / `CLINICAL_API_TIMEOUT_MS` | real+sepsis-java 是 | 后端鉴权令牌（Java 全接口需认证）/ 请求超时（默认 8000） |
| `CLINICAL_DEPT_CODE` | real | 本部署科室编码（宿主授权比对基准，非前端可选范围） |
| `HOST_ALLOWED_ORIGINS` | real | 宿主 origin 精确白名单，逗号分隔 |
| `HOST_AUTH_VERIFY_URL` | real | 宿主授权服务端校验接口 |
| `HOST_AUTH_VERIFY_TOKEN` / `HOST_AUTH_VERIFY_TIMEOUT_MS` | 否 | 校验接口令牌 / 超时（默认 5000） |
| `AI_ENABLED` / `AI_BASE_URL` / `AI_MODEL` / `AI_API_KEY` | 否 | AI LLM，默认关；启用后后三项必填 |
| `AI_TIMEOUT_MS` / `AI_ALLOW_EXTERNAL_ENDPOINT` / `AI_DEMO_PROVIDER` | 否 | AI 超时（默认 30000）/ 公网放行 / 演示模拟回答 |
| `MONGODB_URI` / `MONGODB_DB` / `MONGODB_DEMO_DB` / `MONGODB_REAL_DB` / `MONGODB_TIMEOUT_MS` | 否 | 本系统审计镜像库（非源库）；demo/real 分库 |
| `ALERT_STORE_PATH` | 否 | 未配 Mongo 时演示预警落盘路径 |
| `DASHBOARD_MUTATION_TOKEN` | 否 | 写操作叠加守卫（非身份认证） |
| `QUALITY_DAYS` | 否 | ICU-05 汇总天数（Java 内算），默认 7 |
| `QUALITY_API_BASE_URL` / `QUALITY_API_TOKEN` / `QUALITY_PERIOD` / `QUALITY_ICU_UNIT` / `QUALITY_API_TIMEOUT_MS` | 否 | 旧 quality 服务兼容；未配置时 ICU-05 由 Java 内算 |
| `AGENT_API_BASE_URL` / `AGENT_API_TOKEN` / `AGENT_TIMEOUT_MS` | 否 | 旧临床 AI Agent 路径兼容 |

源库连接（SmartCare/DataCenter）、只读账号、端口等 Java 侧变量
在 Java 仓库的部署配置中维护，不在本仓出现。

## 启动步骤

生产（单包）：

1. 构建 Java：`cd icu-sepsis-intelligence/backend && mvn -Dfrontend.skip=true package`（构建机 JDK 17+；jar 按 release 15 编译，部署机 JDK 15+ 即可运行）。
2. 构建前端并组装单包：`npm ci && npm run build && node scripts/package-single.mjs --jar <jar 路径>`（Node >= 22.24），产物 `../icu-single-package/`。
3. 在部署机把包内 `env.example` 复制为 `.env` 填真实值（UTF-8
   编码，UTF-16 拒绝启动；行内注释与单/双引号由统一解析器处理，
   sh/ps1 行为一致；Java/dashboard 环境变量双向隔离，未知变量
   不传给任一进程；必填与模式一致性启动校验，缺项只报变量名）。
4. 启动：包内 `./start.sh`（Windows `.\start.ps1`），一条命令拉起 Java（回环 8081）+ dashboard（对外 3000）；宿主以 iframe 嵌入 3000 端口页面。
5. 验收：`GET /api/health` 200 且逐项状态符合预期；
   `GET /api/datasource` 逐域联调状态如实（未探活不声称联通）。

开发/联调（dashboard 单独跑，非生产）：

```bash
scripts/start-single.sh            # --skip-install / --skip-build 可选
# Windows: powershell -ExecutionPolicy Bypass -File scripts\start-single.ps1
# 端口 PORT 环境变量，默认 3000；启动后 curl http://localhost:3000/api/health
```

## 启动自检与健康检查

- `GET /api/health`：部署配置完整性自检 + 单包两进程状态
  （dashboard 存活、Java 身份探活 `GET /api/v1/system/health`
  验 envelope 结构，401/403 判令牌问题不算健康），只报配置项名
  与状态，不含患者数据、地址与令牌；含 dashboard 版本号。
  real 必填缺失或 Java 不可用返回 503，demo 探活只标注不阻断。
  real 必填：显式 `DATA_MODE=real`、合法 `CLINICAL_API_KIND`、
  `CLINICAL_API_BASE_URL`、`CLINICAL_DEPT_CODE`、宿主授权两项，
  sepsis-java 另需 `CLINICAL_API_TOKEN`；模式交叉不一致报错。
  `QUALITY_*` 未配置不阻断（ICU-05 由 Java 内算）。
- 单包版本口径：包内 `.icu-single-package` 标记含 dashboard
  版本（package.json 单一来源）、提交号、jar 版本/标题/SHA-256；
  打包校验 jar 为 Spring Boot 可执行包（清单 Main-Class），
  符号链接输出/输入拒绝。就绪判定：Java 身份探活 + dashboard
  `/api/health` 响应，挂死超时判启动失败并强杀两进程。
- `GET /api/datasource`：模式/连接探活与逐域联调状态，
  未探活成功不声称真实联通。

## 影子对账

1. 以演示三元组（`DATA_MODE=demo`+`DEMO_MODE=true`+
   `CLINICAL_SOURCE_MODE=demo`）启动单包，确认 `/api/health` 200、
   页面 DEMO 标识齐全。
2. 配置真实源库只读账号与宿主白名单（仍保持演示三元组），核对
   `/api/health` 逐项状态；此阶段不展示真实患者数据。
3. 在隔离联调环境切真实三元组（`DATA_MODE=real`+
   `DEMO_MODE=false`+`CLINICAL_SOURCE_MODE=smartcare`，三项同切，
   任一不一致启动报错），逐域核对 `/api/datasource`
   联调状态、数据质量（新鲜度/剔除计数）、ICU-05 严格分项
   （pending 单列、分母 0 不显 0%、分项不全抑制、ruleVersion 保留）。
4. 影子期与现行系统并行对账（在院人数口径、科室映射、质控分母、
   SOFA/Bundle 判定抽样），差异书面确认并签字后才进入正式使用；
   影子期不回写生产处置。

## 回滚

- 配置回滚：将 `DATA_MODE` 切回 `demo` 或下线单包入口，
  真实模式失败不回退演示数据冒充真实，页面明示不可用。
- 版本回滚：整包回退到上一已验收部署包后重启（jar 与前端同包
  一并回退）；回滚前备份本系统审计镜像库，
  ICU-05 历史统计口径以严格分母版为准，不显旧口径完成率。
- 数据回滚：本系统 Mongo 审计镜像与源库/Java 权威不一致时以
  权威为准，人工核对后处理，禁止静默覆盖；源库只读、无回写。

## 禁止启用 DATA_MODE=real 的前置条件

以下任一未满足，禁止在生产启用 real（`/api/health` 必填项为硬门槛，
其余为联调验收门槛）。**当前未真实联调，以下均未验收。**

1. `/api/health` 必填项不齐（Java 后端同源地址/宿主白名单/宿主
   校验接口等）。
2. 源库只读账号未落实：Java 侧 SmartCare/DataCenter 连接未用
   只读账号、最小权限与日志脱敏未验收；敏感信息不得入仓/入日志。
3. 科室口径未书面确认：在院权威口径（人数差异类问题）、科室/
   医疗组编码映射、OPO 占床区分口径未定版。
4. 数据新鲜度 SLA 未确认（源库同步滞后时页面标陈旧，不冒充当前；
   同步责任方与恢复流程未明）。
5. 宿主授权真实环境未验收（origin 白名单、令牌校验、科室范围
   防越权）。
6. Java 新接口未联调验收：评估/SOFA/Bundle 与
   `/api/v1/quality/icu05-summary` 严格分项未在真实数据上核对，
   检验/设备等信号缺失语义未确认（缺失不等于正常）。
7. 影子对账未完成或未签字：与现行系统并行对账差异未书面确认。
