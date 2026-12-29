# 宿主授权接口矩阵（后端读权限闭环）

> 架构定版：Dashboard iframe 嵌入 ICU 宿主，`window.postMessage`
> 为唯一集成模式；身份、角色、科室、患者访问权限由宿主确认。
> 不实现 SSO、独立登录、用户/角色/科室权限管理。
> 后端逐请求向 `HOST_AUTH_VERIFY_URL` 服务端验证宿主授权令牌
> （只从 `x-host-grant-token` 请求头读取，禁止进 URL，不缓存），
> 按验证返回的 `permissions` / `deptCodes` / `patientId` / `stayId`
> 放行。前端 `context.permissions` 与隐藏按钮不是服务端授权依据。

## 通用规则

- 真实模式无令牌 → 401；令牌无效/过期 → 401；校验服务超时、
  非 200、响应结构错误 → 502 拒绝；校验未配置 → 403 明示未接通。
- 权限不足 → 403；科室不在授权范围 → 403；患者/stay 超出限定
  范围 → 403；令牌出现在 URL → 400。
- 资源科室由服务端配置决定（`CLINICAL_DEPT_CODE`，DEMO 为 ICU），
  必须与宿主授权范围真比较。前端 `deptCode` 参数不是授权依据：
  携带时必须与授权范围一致，省略也不能绕过（无参数同样校验）。
  资源科室未知（真实模式未配置）→ 403 拒绝，不默认读取全部患者。
- 患者限定授权：单患者接口只许该患者，列表只返回该患者，
  科室聚合接口（质控/科室/数据质量）拒绝。
- stay 限定授权：只许该住院记录；未传 `stay` 时强制落到授权 stay；
  加载后复核实际 stay；不透出其他住院记录元数据。
- `agent:use` 仅表示可使用 AI 问答/草稿生成功能（`/api/agent` POST、
  `/api/ai/features` POST），最小权限叠加：问答与普通功能另需
  `page:read`，预警解释另需 `alert:read`，质控数据另需
  `quality:read`；不扩大科室/患者/stay 范围，不含医嘱、处置或
  数据写权限；AI 草稿恒待人工审核。
- 宿主授权更新（AUTH_UPDATED）为全量替换：未携带的令牌/患者/
  stay/主体标签一律清除旧值，不残留旧授权。校验响应严格 schema
  （未知字段/重复权限/脏科室编码拒绝），重定向拒绝跟随。
- 聚合接口患者限定与 stay-only 限定授权均拒绝（stay-only 不旁路）；
  `/api/patients` 的 wardPriority/dataQuality 按授权范围过滤/抑制。
- DEMO 模式用明确标识的模拟宿主预设（全权限/预警处置/只读/
  质控查看/其他科室/会话过期）；真实模式忽略模拟预设，不回退 DEMO。
- 错误响应中文，不回显令牌与校验地址。

## 接口矩阵（app/api 全部 19 个路由）

| 路由 | 方法 | 分类 | 所需权限 | 范围校验 |
|---|---|---|---|---|
| `/api/patients` | GET | 受保护只读 | `page:read` | 科室；列表按患者/stay 过滤，聚合计数按过滤范围重算 |
| `/api/patients/[id]` | GET | 受保护只读 | `page:read` | 科室 + 患者 + stay（请求与实际双重） |
| `/api/patients/[id]/scores` | GET | 受保护只读 | `page:read` | 科室 + 患者 + stay |
| `/api/patients/[id]/observations` | GET | 受保护只读 | `page:read` | 科室 + 患者 + stay |
| `/api/alerts` | GET | 受保护只读 | `alert:read` | 科室；列表按患者/stay 过滤 |
| `/api/alerts/[id]` | GET | 受保护只读 | `alert:read` | 科室 + 预警归属范围；越界与不存在同为 404 |
| `/api/alerts/[id]` | PATCH | 受保护写 | `alert:write` | 科室 + 预警归属患者/stay；处置人只认宿主上下文（请求体 handledBy 拒绝），状态机防终态重开；mutation token 配置时叠加 |
| `/api/risk` | GET | 受保护只读 | `page:read` | 科室；单患者校验范围，列表按范围过滤 |
| `/api/timeline` | GET | 受保护只读 | `page:read` | 科室 + 患者 + stay |
| `/api/replay` | GET | 受保护只读 | `page:read` | 科室；条目/预警按范围过滤，计数按范围重算 |
| `/api/quality` | GET | 受保护只读 | `quality:read` | 科室聚合；患者限定授权拒绝 |
| `/api/department` | GET | 受保护只读 | `page:read` | 科室聚合；患者限定授权拒绝 |
| `/api/data-quality` | GET | 受保护只读 | `page:read` | 科室聚合；患者限定授权拒绝 |
| `/api/realtime/stream` | GET | 受保护只读（真实未接通） | `page:read` | 科室；未授权不建流。真实推送接入时同样先授权；EventSource 无法带请求头，须改 fetch 流或宿主会话凭据，令牌禁止进 URL |
| `/api/agent` | GET | 公开状态 | — | AI Provider 状态，不含患者数据 |
| `/api/agent` | POST | 受保护写 | `agent:use` | 科室 + 患者/stay 范围；授权含 stayId 时服务端确认 patientId↔stayId 对应，只用已验证 stay 服务端组装脱敏上下文（前端 context 自由文本不喂模型，问题先清洗电话/身份证/住院号）；输出过数字/剂量/处置/确诊/标识校验，不合格拒绝明示；旧 `AGENT_API_BASE_URL` 公网默认拒绝（`AI_ALLOW_EXTERNAL_ENDPOINT` 才放行）且不发送 patientId/stayId 原始标识；mutation token 配置时叠加 |
| `/api/ai/features` | POST | 受保护写 | `agent:use`（质控数据另需 `quality:read`） | 科室；聚合类（dept-report/quality-attribution/nl-query/全科巡查/相似病例）患者或 stay 限定授权均拒绝（stay-only 不旁路）；患者类/alert-explain 做患者/stay 范围 + 对应校验，已验证 stayId 回写后执行防串住院；quality-attribution、含质控的 dept-report、nl-query 质控意图（完成率/Bundle 未完成，含模型分类命中）要求 `quality:read`；事实服务端组装脱敏，不接受前端 context；mutation token 配置时叠加 |
| `/api/datasource` | GET | 公开状态 | — | 模式/连接/联调状态，不含患者数据与地址密钥 |
| `/api/health` | GET | 公开状态 | — | 部署配置完整性自检，只报配置项名与状态，不含患者数据、地址与令牌；配置不完整 503 |
| `/api/host/session` | GET | 公开状态 | — | 调用方自身授权上下文状态，不回显令牌；真实模式带令牌时服务端验证 |
| `/api/host/session` | POST/DELETE | DEMO 专用 | — | 仅 DEMO 切换模拟宿主预设；真实模式 403 |
| `/api/host/permission` | POST | 受保护校验 | 请求体指定能力 | 科室（显式 deptCode 或资源科室，未知拒绝） |

未来新增返回患者信息、诊断、检验、评分、预警、监护数据的接口，
必须先纳入本矩阵并接 `readGuard`/`writeGuard`，不得裸奔上线。

## 页面数据出口（SSR 整改后）

- 全部页面 SSR 只输出静态骨架，不加载患者数据；宿主 postMessage
  授权成功后前端经上表受保护 API 加载（`components/AuthorizedPages.tsx`）。
  未授权不请求患者 API；授权过期/撤销/上下文变化立即清空页面数据、
  取消旧请求、旧响应不回写。详见 `docs/SSR_DATA_SECURITY.md`。

## 已知边界（未在本轮解决，如实记录）
- 资源科室目前是部署级单科室（`CLINICAL_DEPT_CODE`）；适配器
  尚无逐患者科室字段。多科室部署时须由适配器提供资源科室后
  再逐资源比较，在此之前未知科室一律拒绝。

## 验证分层

1. DEMO 模拟宿主验证通过（预设矩阵：全权限/只读/其他科室/过期）。
2. 真实宿主服务端校验逻辑通过模拟测试
   （`tests/host-get-authorization.test.ts` +
   `tests/ssr-data-security.test.ts`，可控模拟校验服务 +
   模拟临床数据集，调用真实 Route Handler 与真实页面组件渲染）。
3. 真实医院宿主尚未联调：`HOST_AUTH_VERIFY_URL` 契约、令牌传递、
   宿主 origin、科室/患者范围口径均待现场确认。
   联调完成前禁止启用 `DATA_MODE=real`。
