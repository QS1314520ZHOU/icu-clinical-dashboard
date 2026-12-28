# 部署说明（内网单机三服务）

口径：本文件只描述部署形态与验收步骤，不含任何真实地址、账号或令牌。
真实值只经部署环境变量注入（见 `.env.example`），禁止写入仓库。

## 拓扑

内网单机（或同内网三机）部署三个服务，浏览器只访问 dashboard，
dashboard 服务端转发上游，浏览器不直连 quality/Java：

| 服务 | 仓库 | 角色 | 对外 |
|---|---|---|---|
| dashboard | icu-clinical-dashboard（Next.js） | 页面与 API，iframe 嵌入宿主 | 宿主内网访问 |
| Java 临床后端 | icu-sepsis-intelligence | 患者/观测/评估/预警权威 | 仅 dashboard 服务端 |
| quality 规则源 | icu-quality-dashboard | ICU-05 质控正式统计 | 仅 dashboard 服务端 |

- 本系统 MongoDB（可选）：预警处置审计镜像；demo/real 必须分库
  （`MONGODB_DEMO_DB` / `MONGODB_REAL_DB`），禁止同库混用。
- AI LLM（可选）：`AI_ENABLED=true` + `AI_BASE_URL/AI_MODEL/AI_API_KEY`
  走 OpenAI 兼容接口（院内部署优先），默认关；未开通时真实模式
  AI 五项返回 503 不生成，DEMO 用模板并标识。旧 `AGENT_*` 路径
  在 AI 未启用时兼容。

## 账号与权限

- 上游数据源账号一律只读：Java/quality 访问源库使用只读账号；
  dashboard 访问 Java/quality 使用最小权限令牌（DOCTOR 角色等
  以现场联调确认为准），令牌只走环境变量与请求头，不进 URL/日志/仓库。
- 本系统不独立登录、不自建用户/角色/科室权限：身份与权限由宿主
  确认，`HOST_ALLOWED_ORIGINS` 精确白名单 + `HOST_AUTH_VERIFY_URL`
  服务端校验；未配置时真实模式拒绝宿主授权与写操作。
- `CLINICAL_DEPT_CODE` 必须是干净科室编码，占位/脏科室串启动自检
  与运行时均拒绝（不作为科室范围查询）。
- AI key 只走环境变量 `AI_API_KEY`，不进仓库/日志/前端；公网
  `AI_BASE_URL` 默认拒绝（患者事实不得默认出院），确需外部服务须
  院方批准后设置 `AI_ALLOW_EXTERNAL_ENDPOINT=true`，内网/回环放行。
  喂模型只喂脱敏事实，输出数字校验失败回退模板、草稿待人工审核。

## 启动自检与健康检查

- `GET /api/health`：部署配置完整性自检，只报配置项名与状态，
  不含患者数据、地址与令牌；必填缺失返回 503。
- `GET /api/datasource`：模式/连接探活与逐域联调状态，
  未探活成功不声称真实联通。
- 配置项与代码读取一一对应见 `.env.example`（测试防漂移）。

## 影子运行步骤

1. 以 `DATA_MODE=demo` 启动，确认 `/api/health` 200、页面 DEMO 标识齐全。
2. 配置真实上游地址/令牌/宿主白名单（仍保持 demo），核对
   `/api/health` 逐项状态；此阶段不展示真实患者数据。
3. 在隔离联调环境切 `DATA_MODE=real`，逐域核对 `/api/datasource`
   联调状态、数据质量报告（新鲜度/剔除计数）、ICU-05 严格分项
   （pending 单列、分母 0 不显 0%、分项不全抑制、ruleVersion 保留）。
4. 影子期与现行系统并行对账（在院人数口径、科室映射、质控分母），
   差异书面确认后才进入正式使用；影子期不回写生产处置。

## 回滚

- 配置回滚：将 `DATA_MODE` 切回 `demo` 或下线 dashboard 入口，
  真实模式失败不回退演示数据冒充真实，页面明示不可用。
- 版本回滚：按 Git 提交号回退 dashboard/quality 各自版本后重启；
  预聚合数据（quality 汇总表）回滚前先备份，重建须用严格分母版
  重新预聚合，历史行无 formal_* 时完成率抑制不显旧值。
- 数据回滚：本系统 Mongo 审计镜像与上游权威不一致时以上游为准，
  人工核对后处理，禁止静默覆盖。

## 禁止启用 DATA_MODE=real 的前置条件

以下任一未满足，禁止在生产启用 real（`/api/health` 必填项为硬门槛，
其余为联调验收门槛）：

1. `/api/health` 必填项不齐（临床后端/宿主白名单/宿主校验接口等）。
2. Java `clinical-data` 源集合与返回编码未证实（观测链路未联通）。
3. quality 严格分母版未部署或新透传分项未实际返回；历史预聚合
   未重建（无 formal_*/ruleVersion 的行完成率抑制）。
4. 在院权威口径（124 vs 127 类差异）与科室/医疗组编码映射未书面确认。
5. 数据新鲜度 SLA 未确认（源库滞后时页面标陈旧，不冒充当前）。
6. 宿主授权真实环境未验收（origin 白名单、令牌校验、科室范围防越权）。
7. 只读账号、令牌最小权限与日志脱敏未验收；敏感信息不得入仓/入日志。
