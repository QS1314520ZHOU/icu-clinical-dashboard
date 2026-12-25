# SSR 数据安全整改验收报告

> 目标：彻底取消服务端页面渲染阶段的 ICU 患者数据加载。
> 服务端只返回静态页面框架；医院宿主经 `window.postMessage`
> 授权初始化成功后，前端经现有受保护 API 加载数据；
> 后端 API 继续逐请求校验宿主授权（见 `docs/HOST_AUTH_MATRIX.md`）。
> 未授权、授权过期、授权撤销时不显示、不保留患者数据。
> 不新增 SSO/自建用户角色权限，不改变 postMessage 协议与临床规则，
> 不启用 `DATA_MODE=real`，不连接生产环境。

## 排查结论（整改前 SSR 出口）

| 出口 | 整改前 | 整改后 |
|---|---|---|
| `app/page.tsx` | 服务端 `getOverview()` + `getDataQualityReport()`，患者卡片数据进 HTML/RSC | 骨架；授权后 `/api/patients` + `/api/data-quality` |
| `app/monitor|labs|organ|sepsis|risk|ai|timeline/page.tsx` | 服务端 `loadSelected()`（总览+选中患者详情+workspace）经 props 下发 | 骨架；授权后 `/api/patients` + `/api/patients/[id]`，客户端装配 workspace |
| `app/patients/[id]/page.tsx` | 服务端 `loadPatient()` 全量详情经 props 下发 | 骨架；授权后 `/api/patients/[id]?stay=` |
| `app/alerts/page.tsx` | 服务端 `getAlerts()` + `getOverview()` | 骨架；授权后 `/api/alerts`（截面时间取 `/api/patients`，无 page:read 时退回当前时间） |
| `app/quality/page.tsx` | 服务端 `loadQuality()` | 骨架；授权后 `/api/quality` |
| `app/department/page.tsx` | 服务端 `loadDepartment()` | 骨架；授权后 `/api/department` |
| `app/replay/page.tsx` | 已是客户端取数，但挂载即请求、无授权门控 | 未授权不请求；授权变化清数据、旧请求作废 |
| `app/layout.tsx` | 数据源/数据库状态徽标、DEMO 预设 cookie（非患者数据） | 不变（无患者数据）；顶栏实时推送改为授权后才建流 |
| `loading/error/not-found` | 静态文案，无数据 | 不变 |
| `generateMetadata/generateStaticParams` | 无 | 无（测试源码扫描守卫） |
| RSC / Link 预取 | 预取含患者数据的 RSC | RSC 只有骨架；主导航 `prefetch={false}`，未授权不提前请求 |
| 服务端缓存/数据缓存 | 页面 `force-dynamic`，无 `unstable_cache` | 保持 `force-dynamic` 不进公开静态生成；患者请求 `cache:"no-store"` |
| 浏览器持久化 | 无 localStorage/sessionStorage | 保持无（测试源码扫描守卫）；令牌只保内存、只走请求头 |

`lib/platform-data.ts` / `lib/platform-services.ts` 保留供受保护 API
路由服务端装配（timeline/quality/department），页面不再引用
（测试扫描 `app/**` 非 api 目录守卫）。

## 授权与数据加载联动

- 门控组件 `components/AuthorizedData.tsx` + 纯逻辑 `lib/host-data.ts`：
  授权指纹（状态/权限/科室/患者/stay/过期时刻/令牌）变化即视为新
  授权上下文；旧数据 key 不匹配立即不可见（过期/撤销即清空），
  旧请求 `AbortController` 取消 + 代次守卫（`LoadGuard`）防回写，
  科室切换不残留旧科室数据；组件以授权指纹为 key 整树重挂，
  清除 Board 内部状态（AI 回答、预警列表等）。
- 未授权不发起患者数据请求（浏览器实测过期预设患者 API 调用 0 次）；
  授权失败/加载失败显示中文错误，不保留旧数据冒充。
- 令牌只放 `x-host-grant-token` 请求头，不进 URL/HTML/日志/
  localStorage/sessionStorage；患者请求一律 `cache:"no-store"`、
  `credentials:"same-origin"`，不跨授权上下文共享缓存。
- DEMO 模拟宿主同样走授权后加载路径；过期预设清数据不请求，
  DEMO 数据明确标识，不冒充真实患者数据。

## 全部患者数据出口及授权方式

页面层无数据出口；数据只经以下受保护 API（逐请求服务端校验，
权限与 patient/stay/department 范围见 `docs/HOST_AUTH_MATRIX.md`）：

- 总览：`/api/patients`（page:read）+ `/api/data-quality`（page:read 聚合）
- 监护/检验/器官/脓毒症/风险/AI/时间轴：`/api/patients` +
  `/api/patients/[id]`（page:read，含 series/scoreHistory 装配字段，
  与详情同一授权范围）+ `/api/agent` 状态（公开，无患者数据）
- 患者工作台：`/api/patients/[id]?stay=`（page:read）
- 预警：`/api/alerts`（alert:read）、处置 `/api/alerts/[id]`（alert:write）
- 质控：`/api/quality`（quality:read）；科室：`/api/department`（page:read 聚合）
- 回放：`/api/replay`（page:read）；实时推送：`/api/realtime/stream`
  （page:read，未授权不建流，客户端亦门控）
- 其余评分/观测/风险/时间轴接口同矩阵受保护；公开状态接口
  （datasource/agent GET/host session GET）不含患者数据。

## Agent stay 范围修复

`app/api/agent/route.ts` 不再只凭 patientId：请求可带 `stayId`，
授权限定 stay 时以授权 stay 为已验证 stay（冲突拒绝）；服务端经
适配层确认 patientId↔stayId 真实对应（详情 patient/stay 双核对），
无法确认返回 403 且不调用 Provider；`AiRequest.stayId` 只传已验证
stay，Provider 不得按 patientId 自选其他住院。AiBoard 发送当前
stayId。stay-only 授权、他人 stay、历史 stay 均有测试覆盖。

## 测试与实测（真实结果）

- 新增 `tests/ssr-data-security.test.ts` 18 用例：全部页面组件真实
  SSR 渲染无姓名/诊断/床位/SOFA 数值、源码出口扫描、未授权不调
  API、令牌只走头 + no-store、过期清数据、撤销旧请求不回写、
  科室切换指纹、患者限定、stay-only Agent、Provider 已验证 stay、
  DEMO 保持功能、REAL 不回退 DEMO。API 均调用真实 Route Handler，
  宿主校验/临床/AI 为可控模拟。
- 全量 `npm test`：298/298 通过（20 文件，基线 280 + 新增 18）。
- `npm run build`：通过，全部页面动态渲染（ƒ），无静态预渲染患者页。
- 生产实测（DEMO）：首页与监护 RSC 抓取无种子姓名/诊断；
  浏览器授权后总览/监护/工作台/预警/质控/科室/回放数据正常渲染，
  无页面错误；过期预设页面显「患者数据已清空」、患者 API 调用 0 次；
  过期预设 API 401。
- 生产实测（REAL 未配置，仅本地进程验证隔离，未启用对外服务）：
  首页/患者页 HTML 无患者信息、显等待宿主授权；API 401 零泄漏。

## 验证分层（明确区分）

1. 自动化测试通过：298/298，含 SSR 骨架与 Agent stay 专项。
2. DEMO 模式验证通过：模拟宿主授权后加载、过期清数据浏览器实测。
3. 真实宿主尚未联调：postMessage 授权、校验接口、origin、范围
   口径待现场确认；真实模式校验逻辑仅模拟测试通过。
4. 生产真实数据尚未验证：未连接医院生产环境，
   继续禁止启用 `DATA_MODE=real`。
