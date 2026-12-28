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

### AI 功能（九项嵌工作流，五项已下线界面）

保留九项，入口在医生正在看的页面，不用专门去 AI 工作台
（主导航已移除 AI、患者工作台已移除 AI 页签，`/ai` 路由保留为
次级深链入口，只显保留项）：

- `patient-summary` 病情摘要：患者工作台概览顶部默认区块，
  一键生成/重新生成
- `handover-draft` 交班草稿：患者头「交班草稿」入口 +
  总览「科室交班清单」（全科患者按床号逐个顺序生成，
  每份可编辑、人工确认）
- `rounds-points` 查房要点：患者头「查房要点」入口
- `alert-explain` 预警解释：预警中心审计详情与患者预警页签内
  「AI 解释」，点开才生成
- `lab-interpretation` 检验异常解读：检验页与患者检验页签
  异常指标旁
- `nl-query` 自然语言查询：顶栏搜索框，结果下拉展示；
  意图白名单服务端确定性执行、rows 返回床号姓名、
  写操作拒绝只查不改
- `antibiotic-timeliness` 抗生素时效解读：脓毒症页时效面板下，
  首剂是否及时/疗程/培养回报后建议核查降阶梯，只提示不下医嘱
- `change-attribution` 病情变化归因：患者概览，SOFA/指标变化
  与同时事件汇总，相关不等于因果、不确诊
- `similar-cases` 相似病例检索摘要：脓毒症页，同诊断同类组
  聚合统计（在科评分分布/历史已出科例数与住院时长），
  只聚合不露个人标识；转归字段未接入，不统计转归率，
  无同类数据明示；患者限定授权拒绝（聚合口径）

**已下线（界面移除，代码保留）**：`dept-report` 科室日报/周报、
`quality-attribution` 质控归因、`family-communication` 家属沟通要点、
`transfer-summary` 转科/出院小结、`order-check` 医嘱核查提示。
后端 `lib/ai-features.ts` 与接口契约未删，界面无入口；
恢复须重新评估临床价值。

口径：事实服务端组装不信前端 context；喂模型只喂脱敏必要字段
（无姓名/住院号/诊疗号/电话/身份证/床号，NL rows 不喂模型）；
模型输出数字必须能在事实中找到，编造数字/用药剂量指令/确诊
表述/英文残留校验失败回退模板并写 `fallbackReason`，调用失败/
超时同样回退；DEMO 未配置 LLM 用模板并标识，真实模式未配置
503 `ai_unconfigured` 不生成；全部草稿 `requiresReview=true`、
可编辑、人工确认、不自动保存。LLM 接入
`AI_ENABLED/AI_BASE_URL/AI_MODEL/AI_API_KEY`（OpenAI 兼容、
默认关、key 只走环境变量、公网地址默认拒绝须院方批准 +
`AI_ALLOW_EXTERNAL_ENDPOINT=true`）。授权：`agent:use` +
聚合类患者限定拒绝 + 患者/预警 scope 与 stay 对应校验。
真实 LLM 服务未联调，以 mock chat completions 契约测试验证。
另：临床核查提示（规则引擎，非 AI）已嵌患者概览——恶化趋势
核查清单、Bundle 时效倒计时（T0 参考、非正式判定）、关键指标
异常核查、评分变化解读，依据与取舍见
`docs/AI_CLINICAL_RESEARCH.md`，实现 `lib/clinical-checks.ts`。
抗生素时效（规则，非 AI）已嵌脓毒症页与患者概览——首剂距
识别参考时刻（疑似感染事件，非正式判定）、疗程天数（在用/
停用明示）、培养送检与回报状态；超 1 小时未首剂标红，
识别前已用明示，真实模式培养回报未接入明示不编造阳性阴性，
实现 `lib/antibiotic-timeliness.ts`、`components/AntibioticPanel.tsx`。
Bundle 时效复盘（规则聚合，非 AI）已嵌质控页——每项实际耗时
（乳酸/血培养/抗生素/补液启动/升压药/乳酸复测）、卡点步骤
（未达标占比与平均超时）、科室月度时效分布（目标内占比/
中位耗时）；复盘样本只含已确认纳入，待人工审核不进复盘
分母，严格分母不变；真实模式规则源未返回分项完成时间，
复盘明示未接入，演示截面仅单月不编造历史月份，
实现 `lib/bundle-review.ts`、`components/QualityBoard.tsx`。
证据：`lib/ai-features.ts`、`components/AiFeaturesPanel.tsx`、
`app/api/ai/features/route.ts`、`tests/ai-features.test.ts`、
`tests/ai-features-extended.test.ts`、
`tests/antibiotic-bundle-review.test.ts`；
截图 `docs/screenshots/sepsis-antibiotic.png`、
`docs/screenshots/quality-bundle-review.png`。

## 二、已实现但缺测试（1）

| 模块 | 缺口 |
|---|---|
| 页面点击交互（页签点击、筛选点击、回放播放） | 无 DOM 测试库；已补 SSR 渲染、深链 initialTab、逻辑与路由测试，点击路径靠生产实测与截图 |

原六类缺测试已补齐：七类 Board 空/未知/不完整渲染、工作台 14 页签（AI 页签已移除、功能嵌工作流）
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
