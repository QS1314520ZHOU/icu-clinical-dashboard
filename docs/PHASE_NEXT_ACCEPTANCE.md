# 下一阶段验收记录（2026-12-25）

## 实际完成页面
- 总览增强 `/`：床位统计、医疗组分布、筛选/检索/排序、patient_card 卡片、预警深链。
- 患者工作台 `/patients/[id]`：顶部信息 + 左侧 15 页签（概览/生命体征/监护/检验/检查/出入量/用药/血管活性药/呼吸支持/器官/脓毒症/风险/预警/时间轴/AI），`?tab=` 深链，stay 区分。
- `/monitor` 多参数监护、`/labs` 检验检查、`/organ` 多器官评估、`/sepsis` 脓毒症专科（五状态，规则非 Sepsis-3 诊断）。
- `/risk` 风险预测七任务（模型未启用明示，趋势规则非 ML）、`/ai` AI 工作台（未配置明示，规则摘要标注待人工审核）、`/quality` ICU-05 质控（适配层消费规则源、前端不重算分母、pending_review 单列、K-01 冲突红框提示且正式完成率抑制）、`/timeline` 时间轴回放、`/department` 科室分析、`/alerts` 预警中心增强（生命周期筛选/深链/审计）、`/replay` 全科回放保留。
- 平台主导航整合全部工作区，数据源/数据库徽标保留。

## 测试与构建（实际运行）
- `npm test`：121/121 通过（原 94 + workspace 12 + platform-phase2 15）。
- `npm run build`：通过，全部新路由为动态页。
- 生产服务实测（演示模式）：`/`、`/monitor`、`/labs`、`/organ`、`/sepsis`、`/risk`、`/alerts`、`/ai`、`/quality`、`/timeline`、`/department`、`/replay`、`/patients/p01`（含 tab 深链）均 200；`/api/patients`、`/api/risk`、`/api/quality`、`/api/department`、`/api/datasource` 200；`/api/timeline` 无参数 400（参数校验）。质控页含 K-01 与「演示数据，非正式统计」，风险页含「模型未启用」，AI 页含「规则生成，待人工审核」与未配置状态。
- 真实模式未配置实测：页面显示未配置/未接通，`/api/patients`、`/api/quality` 返回 503，种子患者名零泄漏，不回退演示数据。
- 未做浏览器视觉截图验收（密度/窄屏待 Qin 看 demo）。

## 接口接通状态
- 代码核对 + 契约测试：Java sepsis-assessment/icu05-bundle/ward-priority/models/status、预警处置、quality 规则源转发（mock HTTP）。
- 真实联调：未完成（无医院环境、后端地址/令牌、quality 服务、Mongo 实例、Agent 服务均未提供）。

## 未完成事项
见 KNOWN_ISSUES_BACKLOG.md，重点：K-01 pending_review 分母口径与 Java 移植分叉待决策；模型预测接口、AI 已配置路径、真实 ADT 流量、空床准确床号、扩展检验/设备参数真实契约均待联调。

## DATA_MODE=real 可否安全启用
不能。前提同第三轮结论：Java 后端地址/令牌/DOCTOR 角色与真实联调、字段补齐确认、评估副作用口径、Mongo 连通、科室范围与权限实测，另加 K-01 质控口径决策。

## 第一轮临床规则统一（2026-12-25 追加）

- 严格口径落地：pending_review 不进正式分母、单独统计、不混入完成率；
  单一分母模块 lib/icu05-denominator.ts，质控页六项区隔展示
  （正式分母/完成/未完成/待人工审核/不可评估/数据缺失）+ 规则源原始分母。
- quality 适配器按真实接口签名修正（indicators/list?period、
  detail?period&part、trend?year，此前缺必填参数真实调用会 422）；
  分项不足无法精确区隔时抑制完成率并说明缺字段。
- MAP/乳酸窗口、补液三态、诊断匹配契约函数与回归测试；
  升压药剂量缺失不再按 0 掩盖；全站缺失中文状态统一。
- 差异表与本体待改清单：docs/CLINICAL_RULES_UNIFICATION.md。
- 测试 140/140、构建通过、生产实测质控页与 real 隔离（见该文档与提交）。
- 仍不能安全启用 DATA_MODE=real：真实联调未完成，quality 本体
  active 分母与分项透传待改，Java 分叉待对账。

## 功能框架补齐轮（2026-12-25 追加）

开发阶段调整：优先完成全部功能框架，真实环境联调暂缓为第三阶段，
不作为框架开发阻塞。完整清单见 `docs/FEATURE_CHECKLIST.md`
（六类：已完成且测试通过 18 / 已完成缺测试 6 / 只有页面缺逻辑 0 /
只有后端缺前端入口 2 / 尚未开发 5 / 真实未接入无法验证单列第三阶段）。

- 补齐：深链患者不存在不换人、AI 切患者清状态与未配置禁用、
  未知参考不判正常、时间轴不取未来评分、风险口径一致、
  API 统一错误码/未知参数/分页排序、预警处置原因贯通审计、
  真实预警仅 404 降级并标 origin、数据源未探活不声称已连接、
  姓名/床位/诊断缺失 null 中文展示、总览刷新与患者选择器检索、
  回放真实 asOf 与竞态防护、加载/错误/404 边界、Mock 统一登记、
  写操作可选令牌守卫、科室演示流量负数修复。
- 测试：`npm test` 168/168（12 文件，新增 framework 路由层 10+1）。
- 构建：`npm run build` 通过（13 页面 + 14 API 路由）。
- 生产实测（演示）：13 页面全 200；关键 API 200，未知参数 400 带 code；
  无效深链患者明确提示不存在。
- 生产实测（real 未配置）：patients/alerts/quality/datasource 均 503，
  响应零种子泄漏（无演示姓名/床号），总览页无演示患者。
- 截图（缓存 Playwright headless Chromium，1440×1000）：
  `docs/screenshots/overview.png`、`workspace.png`、`monitor.png`、
  `quality.png`、`alerts.png`。
- 框架完成与真实联调分开算；第三阶段清单见 FEATURE_CHECKLIST.md 文末。
- 仍不能安全启用 DATA_MODE=real，继续禁用。

## 剩余功能补齐轮（2026-12-25 追加）

- 三处修复：数据质量四状态文案（no_data 不显无异常）、页脚 DEMO/REAL
  动态、41b06dc 精简审查（未知/无数据/不可评估/未接入/模型未启用区分，
  恢复器官总分下限等必需提示，AI 摘要姓名床位缺失不再显 null）。
- 五项功能：历史住院选择器、图表 Tooltip、打印、实时推送框架（SSE+
  DEMO 模拟事件）、宿主授权框架（iframe+postMessage 版本化协议、
  origin/source 校验、后端验证边界、科室范围、DEMO 模拟宿主；
  不做 SSO/独立登录/自建用户角色科室体系）。
- 六类缺失测试补齐；AI Provider 与风险模型状态框架 DEMO 可验证。
- 测试与构建、生产实测、截图见本轮提交与 FEATURE_CHECKLIST.md。
- 真实联调仍未完成，继续禁止启用 DATA_MODE=real。

## 宿主授权后端读权限闭环（2026-12-25 追加）

- 全部患者数据 GET（patients/详情/scores/observations/alerts/risk/
  timeline/replay/quality/department/data-quality/realtime）服务端
  授权：真实模式无令牌 401、权限/科室/患者/stay 越界 403、
  校验超时/坏响应 502、令牌进 URL 400；department/data-quality/
  quality 无 deptCode 参数也校验，省略不绕过；资源科室未知拒绝，
  不默认全科可读；列表按授权范围过滤，聚合对患者限定授权拒绝；
  写接口（预警处置/AI）补患者/stay 归属校验。
- 接口矩阵：`docs/HOST_AUTH_MATRIX.md`（17 路由分类与授权要求，
  含页面 SSR 授权边界如实记录）。
- 测试：新增 `tests/host-get-authorization.test.ts` 18 用例
  （真实 Route Handler + 可控模拟宿主校验/临床数据集），
  全量 280/280。旧断言 3 处按收紧口径更新（未知科室读拒绝、
  实时流未授权 401、real 无授权 401 而非 503）。
- 三层区分：DEMO 模拟宿主验证通过；真实校验逻辑模拟测试通过；
  真实医院宿主未联调。继续禁止启用 DATA_MODE=real。
