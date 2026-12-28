# 功能清单（完整功能框架盘点）

> 基准：`41b06dc` 起本轮补齐后复核，逐模块对代码与测试核实。
> 框架完成与真实联调分开算；`DATA_MODE=real` 继续禁用。
> **认证口径（定版）**：不需要 SSO、独立登录、自建用户/角色/科室权限管理。
> 身份与权限由 ICU 宿主确认，Dashboard iframe 嵌入宿主，
> `window.postMessage` 为唯一集成模式；后端逐请求验证宿主授权后
> 放行受保护读写，GET 按宿主科室/患者/stay 范围限制。
> DEMO 用明确标识的模拟宿主。接口矩阵见 `docs/HOST_AUTH_MATRIX.md`。

## 一、已实现且测试通过（25）

原 18 项（评分/脓毒症规则/临床回归/ICU-05 严格分母/真实映射与身份/
适配器契约/Java 适配 fixture/Mongo 假仓储/工作台派生/质控科室风险 AI
时间轴派生/种子/路由契约/DEMO-REAL 隔离/总览卡片/预警中心/回放/
边界页/Mock 登记）全部保留，证据见各测试文件；本轮新增 5 项，宿主读权限闭环轮再增 1 项，SSR 数据出口整改轮再增 1 项：

| 模块 | 证据 |
|---|---|
| 历史住院选择器（当前/历史区分、深链 stay、全页签切换不串数据、Mock 三人多次入科、真实不支持明示） | `lib/seed.ts`、`lib/repository.ts`、`components/PatientWorkspace.tsx`，`tests/history-print-chart.test.ts` |
| 图表 Tooltip（指标/数值/单位/采集时间/来源/状态、异常突出、缺失断线不绘 0） | `components/SeriesChart.tsx`、`TrendChart.tsx`、`lib/chart-tooltip.ts`，同上测试 |
| 打印（工作台打印区、导航按钮筛选隐藏、时间来源 DEMO 标识、非正式病历页眉） | `lib/print-report.ts`、`app/globals.css` print 样式，同上测试 |
| 实时推送框架（统一事件、SSE Provider 抽象、DEMO 模拟事件、断线重连/去重/状态、真实未接入明示、不轮询冒充） | `lib/realtime.ts`、`app/api/realtime/stream`、`components/RealtimeStatus.tsx`，`tests/realtime-ai.test.ts` |
| 宿主授权框架（postMessage 版本化协议、origin/source/结构/大小/重复/过期校验、后端验证边界、科室范围、DEMO 模拟宿主、会话过期清上下文） | `lib/host-bridge.ts`、`lib/host-session.ts`、`components/HostBridge.tsx`，`tests/host-bridge.test.ts` |
| 宿主授权后端读权限闭环（全部患者数据 GET 服务端授权、患者/stay 范围、未知科室拒绝、deptCode 省略/改参不绕过、令牌只走请求头逐请求校验、列表按范围过滤、聚合对患者限定拒绝） | `lib/api-helpers.ts` readGuard、`docs/HOST_AUTH_MATRIX.md`，`tests/host-get-authorization.test.ts`（18 用例，真实 Route Handler + 模拟校验服务） |
| SSR 数据出口整改（页面 SSR 只输出骨架、授权后经受保护 API 加载、未授权不请求、过期/撤销清数据旧请求不回写、Agent stay 对应校验） | `components/AuthorizedPages.tsx`、`components/AuthorizedData.tsx`、`lib/host-data.ts`、`docs/SSR_DATA_SECURITY.md`，`tests/ssr-data-security.test.ts`（18 用例） |

另：数据质量四状态文案（ok 检查通过/degraded 存在问题/no_data 无在科
无法检查/demo 演示自检，no_data 不显无异常）`tests/data-quality-display.test.ts`；
页脚 DEMO/REAL 动态文案；AI Provider（未配置/失败/超时/正常、DEMO 模拟
标明、来源与人工审核、不自动医嘱）与风险模型状态（未启用/无法评估/
正常、规则与 ML 分开）`tests/realtime-ai.test.ts`。

### AI 功能（十一项，AI 工作台 + 患者工作台 AI 页签）

`POST /api/ai/features` 十一项（新增交班草稿 `handover-draft`、查房要点 `rounds-points`、医嘱核查提示 `order-check`（只提示不下医嘱）、检验异常解读 `lab-interpretation`、转科/出院小结 `transfer-summary`、家属沟通要点 `family-communication`）：`patient-summary`（诊断/年龄性别/SOFA
子分/24h 趋势/脓毒症筛查/预警/缺失）、`alert-explain`（触发依据 +
按类型核查清单，不给处置医嘱）、`dept-report`（daily/weekly 聚合，
周报无真实周流量明说数据窗限制）、`nl-query`（意图白名单：
sofa_increased/bundle_incomplete/high_risk/pending_alerts/
sepsis_triggered/sofa_above/lactate_above/quality_rate，服务端确定性
执行、rows 返回床号姓名、写操作拒绝只查不改）、`quality-attribution`
（严格分母不变，rate 抑制时不可归因完成率、只分析分项，
pending_review/不可评估/缺失单列）。证据：`lib/ai-features.ts`、
`app/api/ai/features/route.ts`、`tests/ai-features.test.ts`。

口径：事实服务端组装不信前端 context；喂模型只喂脱敏必要字段
（无姓名/住院号/诊疗号/电话/身份证/床号，科室质控只喂聚合，
NL rows 不喂模型）；模型输出数字必须能在事实中找到（归一化
逗号/百分号/小数），编造数字/用药剂量指令/确诊表述校验失败回退
模板并写 `fallbackReason`，调用失败/超时同样回退；DEMO 未配置
LLM 用模板并标识（label 含模板生成/DEMO），真实模式未配置
503 `ai_unconfigured` 不生成，质控源未接通 503 如实；全部草稿
`requiresReview=true`。LLM 接入 `AI_ENABLED/AI_BASE_URL/AI_MODEL/
AI_API_KEY`（OpenAI 兼容、默认关、key 只走环境变量、公网地址
默认拒绝须院方批准 + `AI_ALLOW_EXTERNAL_ENDPOINT=true`），
优先于旧 `AGENT_*` 路径（保留兼容）。授权：`agent:use` +
聚合类患者限定拒绝 + 患者/预警 scope 与 stay 对应校验 +
`quality-attribution` 额外 `quality:read`。真实 LLM 服务未联调，
以 mock chat completions 契约测试验证。

## 二、已实现但缺测试（1）

| 模块 | 缺口 |
|---|---|
| 页面点击交互（页签点击、筛选点击、回放播放） | 无 DOM 测试库；已补 SSR 渲染、深链 initialTab、逻辑与路由测试，点击路径靠生产实测与截图 |

原六类缺测试已补齐：七类 Board 空/未知/不完整渲染、工作台 15 页签
深链、质控科室渲染、`/api/data-quality`、department/risk/timeline/replay
路由、mutation token 守卫（叠加于宿主授权，非用户体系）。

## 三、尚未开发（0）

原五项（历史 stay/Tooltip/打印/实时推送/认证）已按上表实现；
其中认证按定版改为宿主授权框架，不做 SSO/独立登录/自建角色管理。

## 四、只有后端缺前端入口（2）

| 模块 | 说明 |
|---|---|
| `/api/patients/[id]/observations`、`/scores` | 接口齐全，页面经 `/api/patients` 与 `/api/patients/[id]` 授权后取数，无独立调试页 |
| `/api/datasource`、`/api/data-quality`、`/api/host/session` | 状态已在顶栏/总览展示，无独立运维页 |

## 五、需要真实环境联调（不计入框架完成率）

- Java 后端地址、宿主授权校验接口（HOST_AUTH_VERIFY_URL）与令牌传递方式、
  允许嵌入的宿主 origin（HOST_ALLOWED_ORIGINS）、科室范围实测
- quality 地址/周期、严格分母版部署与历史预聚合重建核对
- 可达 MongoDB、索引与重启恢复；补液实际执行量字段确认
- Java 字段补齐、assessment GET 副作用口径、K1/MAP 对账、mvn 复跑
- 真实推送服务（WebSocket/SSE）地址与事件契约；真实 AI/模型服务
- 授权测试患者全链路追溯与一致性验证；完成前禁止启用 `DATA_MODE=real`

## 六、暂时无法实现及原因

| 事项 | 原因 |
|---|---|
| 真实历史 stay 查询 | Java 接口未支持指定 encounter，界面明示能力限制，待后端加参数 |
| 真实推送/AI/模型已配置路径 | 服务未提供；框架与 DEMO 模拟已备，未配置明示 |
| 宿主授权真实校验 | 宿主校验接口未接通；真实受保护读写拒绝，不凭前端声明放行 |

## 历史记录

此前六类计数（18/6/0/2/5/第三阶段单列）为框架补齐轮口径，
其中「统一认证/SSO/角色×科室权限」一项已按宿主授权定版改写，
不再作为待开发项；其余历史结论保留在 PHASE_NEXT_ACCEPTANCE.md。
