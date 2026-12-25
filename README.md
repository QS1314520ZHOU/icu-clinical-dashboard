# ICU 临床监护仪表盘（演示项目）

多床位风险总览 + 单患者详情 + SOFA/qSOFA 器官评分 + 脓毒症预警证据链 + 时间回放。
Next.js（App Router）+ TypeScript + Tailwind CSS 全栈单体，PostgreSQL + Prisma schema 预留。

> **演示边界**：本项目数据为确定性模拟种子生成，**不是真实患者数据，也不是 MIMIC 数据**；
> 评分与预警为演示规则（Sepsis-3 思路简化），仅供教学演示，**不得用于临床决策**。

## 快速启动（无需数据库）

```bash
npm install
npm run dev        # 开发：http://localhost:3000
# 或生产模式
npm run build && npm start
npm test           # 评分/规则/种子单元测试
```

演示模式下 API 读内存种子数据；预警处置状态保存在内存，服务重启后重置。

## 功能清单

| 页面 | 内容 |
| --- | --- |
| `/` 床位总览 | 统计条（总床位/占用/高风险/未处理预警）+ 12 床患者卡片，按风险排序，可按风险筛选、按风险/SOFA/床号排序；卡片含床号年龄性别、住院天数、关键生命体征、SOFA/qSOFA、风险等级、最近预警原因 |
| `/patients/[id]` 患者详情 | 生命体征与检验 48 小时趋势图（坐标/单位/参考带/异常点）、SOFA 六子项逐项得分与依据、qSOFA 三项、干预时间线、预警证据明细与评分口径展开 |
| `/alerts` 预警中心 | 按等级/时间排序，状态筛选，确认/处置完成/忽略/重开（真实写回内存状态） |
| `/replay` 时间回放 | 播放/暂停/倍速/拖动时间轴/跳到预警时刻，总览卡片与评分按回放时刻重算 |

### API

| 接口 | 说明 |
| --- | --- |
| `GET /api/patients?risk=high&sort=risk\|sofa\|bed&hour=47` | 总览列表（带单位表、时间窗） |
| `GET /api/patients/[id]?hour=47` | 单患者摘要、评分快照、干预、预警 |
| `GET /api/patients/[id]/observations?code=map&from=0&to=47` | 时序观测（带单位与标签） |
| `GET /api/patients/[id]/scores?hour=47` | SOFA 子项、qSOFA、脓毒症判定、逐时历史 |
| `GET /api/alerts?status=pending&level=high` | 预警列表（证据 JSON） |
| `PATCH /api/alerts/[id]` | 更新处置状态，body `{ "status": "acknowledged" }` |
| `GET /api/replay?hour=20` | 该时刻总览快照与已触发预警 |

## 评分与预警口径

- **SOFA**（`lib/sofa.ts`，纯函数）：呼吸（PaO₂/FiO₂ + 是否呼吸支持）、凝血（血小板）、
  肝（胆红素）、心血管（MAP + 血管活性药剂量）、中枢（GCS）、肾（肌酐 + 24h 尿量）
  各 0–4 分，总分 0–24，取 24 小时窗最差值。
- **缺失处理**：子项数据缺失时不计分、**不默认当正常**；总分为已知子项之和（下限），
  界面显示 `≥总分（有缺项）` 并注明缺失器官。种子数据中 ICU-10 故意缺失胆红素演示此行为。
- **qSOFA**：呼吸 ≥22、收缩压 ≤100、GCS <15 各 1 分，≥2 高风险；缺失项单独标注。
- **脓毒症预警**（`lib/sepsis.ts`）：疑似感染（抗生素/血培养事件，48h 窗口）合并
  SOFA 较事件时刻基线急性升高 ≥2 触发；乳酸 ≥2 或尿量 <30 mL/h 升为警告，
  乳酸 ≥4 或 MAP <65 且使用升压药升为高风险。每条预警保存证据快照
  （基线/当前 SOFA、乳酸、MAP、尿量、缺失项、时间窗）。
- **综合风险**：取脓毒症分层、SOFA 总分、qSOFA、MAP、SpO₂ 的最高等级；
  风险色之外始终带文字标签。

## 数据说明

- `lib/seed.ts`：确定性种子（mulberry32，同种子结果一致），12 名模拟患者 × 48 小时，
  生命体征逐小时、检验每 6 小时、GCS 每 2 小时；故事线含稳定、脓毒症恶化/恢复/中度、
  ARDS、心源性休克、肾衰竭、神经重症等。结构对齐 MIMIC-IV
  （patients / icu_stays / observations / interventions）。
- 界面顶部与页脚均标注「演示数据」。

## 接 PostgreSQL

1. 准备 PostgreSQL，复制 `.env.example` 为 `.env` 并填写 `DATABASE_URL`。
2. `npm run db:migrate`（按 `prisma/schema.prisma` 建六张表：
   `patients`、`icu_stays`、`observations`、`interventions`、`scores`、`alerts`，
   证据与子项用 JSON 快照字段）。
3. 用 Prisma 实现 `lib/repository.ts` 的同名函数（`getOverview` / `getPatientDetail` /
   `getAlerts` / `updateAlertStatus` 等），页面与 API 路由不变；
   评分逻辑仍走 `lib/sofa.ts` / `lib/sepsis.ts` 纯函数，结果可落 `scores` / `alerts` 表。

当前仓库**未连接真实数据库**，Prisma 仅提供 schema 与迁移脚本入口。

## 换成 MIMIC-IV Demo

1. 从 PhysioNet 下载 MIMIC-IV Demo（公开演示子集，注意其使用协议），解压 hosp/ 与 icu/ 的 CSV。
2. 运行导入脚本骨架：

   ```bash
   npm run import:mimic -- <csv目录> data/imported.json
   # 自带模拟样例验证：npm run import:mimic -- scripts/sample-mimic data/imported.json
   ```

   脚本内含 chartevents / labevents 常用 itemid → 指标代码映射表（使用前按
   `d_items` / `d_labitems` 复核），华氏温度自动转摄氏，只取入科后 48 小时窗。
3. 已知未覆盖（脚本中已注明）：PaO₂/FiO₂ 需血气 PaO₂ 与 FiO₂ 时间配对；
   抗生素/血培养/升压药干预需接 `prescriptions`、`microbiologyevents`、`inputevents`；
   诊断需接 `diagnoses_icd`；GCS 需合并 Eye/Verbal/Motor 三项；尿量需按小时聚合。
4. 导入产物与种子数据同构，接 Postgres 时改为逐表 upsert。

## 目录结构

```
app/                  页面与 API 路由（App Router）
  page.tsx            床位总览
  patients/[id]/      患者详情
  alerts/  replay/    预警中心 / 时间回放
  api/                patients、alerts、replay 接口
components/           总览卡片、预警表、回放播放器、SVG 趋势图、风险标签
lib/
  types.ts            领域类型与指标元数据（单位/参考范围）
  sofa.ts             SOFA / qSOFA 纯函数评分
  sepsis.ts           脓毒症预警规则与综合风险分层
  seed.ts             确定性模拟数据生成
  repository.ts       仓储层（演示内存实现，Prisma 切换点）
prisma/schema.prisma  PostgreSQL 六表 schema
scripts/              MIMIC-IV Demo CSV 导入骨架 + 模拟样例
tests/                评分边界、预警触发、缺失处理、种子确定性测试
```

## 已知限制

- 未接真实数据库与真实数据；预警状态内存保存，重启重置。
- 评分窗为固定 24 小时最差值，基线 SOFA 取疑似感染事件时刻评分（演示简化口径）。
- 趋势图为自定义 SVG，未做缩放/十字线交互。
