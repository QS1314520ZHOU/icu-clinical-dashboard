# 营养 / 呼吸治疗模块迁移对照

来源：icu-alert-system `NutritionSupportDashboard.vue` / `RespiratoryTherapistDashboard.vue`
及后端 nutrition/respiratory service 与扫描器（只读分析，未运行其代码）。
落点：dashboard `/nutrition`、`/respiratory`，走现有数据层与宿主授权，
每页独立地址可 iframe 深链（`?patient=<id>` 选人，`?embed=1` 隐藏顶栏页脚）。

## 已迁移（口径修正后）
- 营养：分期动态热量/蛋白目标（早期低热卡）、48h 启动时效、达标率、
  不耐受信号+中断关联、再喂养电解质核查、血糖提示、缺失即未知。
- 呼吸：全科氧合概览、通气参数、SBT 脱机初筛门槛
  （FiO₂≤50%、PEEP≤8、氧合指数≥150、RASS −2~+1、无血管活性药；
  FiO₂/PEEP 缺失不进入初筛，RASS/循环缺失待核实）、VAP 预防五项核查。
- AI：营养评估摘要、呼吸支持评估摘要草稿（脱敏、数字校验、人工确认）。

## 未迁移及原因
- 自创营养分/安全分/SBT 分与优先级权重：无临床依据，删除。
- 配方密度硬编码文本估算热量：双计与子串误判，须结构化医嘱含量或院内配方字典。
- 任务创建/关闭闭环：源实现为假闭环（关闭不读），待 dashboard 任务体系统一后做真闭环。
- 人机不同步、膈肌保护、呼吸恶化预测、机械功率：波形/Edi/模型数据源未接通。
- 气道记录补录、困难气道预案、SBT 一键通过/失败：写操作需结构化录入与权限设计，不照搬。
- HFNC ROX / NIV HACOR：氧疗方式结构化数据未接入，接通后补。

## 数据现状
- DEMO：营养途径/达标/VAP 记录为确定性派生（mock-registry 登记，界面标演示）；
  呼吸参数沿用既有 DEMO 派生。
- 真实模式：营养结构化字段（途径/给予量/耐受/体重）与呼吸机参数
  （模式/PEEP/潮气量）、RASS、VAP 结构化记录接口未接入，页面如实显未知；
  氧合（FiO₂/氧合指数/SpO₂）与通气干预记录为适配层真实数据。
  接入源集合参考：drugExe 营养医嘱、bedside 耐受、deviceBind/deviceCap 通气参数、
  score RASS、airway_records VAP（字段映射须现场核对后启用）。
