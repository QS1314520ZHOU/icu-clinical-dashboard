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
