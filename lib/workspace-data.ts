/**
 * 患者工作台扩展数据层（监护参数 / 检验扩展 / 检查 / 出入量 / 用药 / 呼吸支持）。
 *
 * 口径（严格隔离）：
 * - 演示模式：由既有种子时序（体温/乳酸/肌酐/胆红素/血小板/氧合等）
 *   确定性派生，全部标注 DEMO 派生，不冒充真实检验/监护设备数据；
 *   同一输入每次结果一致，无随机数。
 * - 真实模式：只映射适配层已有观测与干预（血小板/胆红素/肌酐/乳酸/
 *   PaO₂/FiO₂、抗生素/血管活性药、尿量）；其余明确「未接入」，
 *   绝不回退种子、不编造数值。
 * - 缺失不伪造：无置管/未通气患者的 IBP/CVP/EtCO₂ 为 null 并注明原因，
 *   不给所有人补一套假参数。
 */
import type {
  Intervention, IcuStay, MetricCode, Patient, RiskLevel,
} from "./types";
import { METRICS, interventionLabel } from "./types";
import { cleanGroupLabel } from "./dept-code";
import { demoVentParams } from "./nutrition-respiratory";

export interface Point {
  hour: number; value: number;
  /** 采集绝对时间 ISO（适配层观测带入；派生点可缺省） */
  time?: string | null;
  /** 点级来源（seed/real/原文）；缺省用图表级 source */
  source?: string | null;
  quality?: string | null;
}
export type SeriesMap = Partial<Record<MetricCode, Point[]>>;

export type LabCategory =
  | "血常规" | "炎症" | "凝血" | "肝功能" | "肾功能" | "电解质"
  | "血气" | "乳酸" | "心肌" | "培养" | "影像";

export const LAB_CATEGORIES: LabCategory[] = [
  "血常规", "炎症", "凝血", "肝功能", "肾功能", "电解质",
  "血气", "乳酸", "心肌", "培养", "影像",
];

export interface LabItem {
  code: string;
  label: string;
  category: LabCategory;
  unit: string;
  ref: [number, number] | null;
  decimals: number;
  points: Point[];
  /** 数据来源标注：种子观测 / DEMO 派生 / 适配层观测 */
  source: string;
  /** 与 SOFA/脓毒症的关联说明（入口提示） */
  link?: string;
}

export interface ExamResult {
  id: string;
  category: "培养" | "影像" | "心电" | "超声";
  title: string;
  hour: number | null;
  result: string;
  conclusion: string;
  status: "已回报" | "初步回报" | "待回报";
  source: string;
}

export interface Medication {
  id: string;
  name: string;
  category: string;
  dose: string;
  route: string;
  frequency: string;
  startHour: number;
  endHour: number | null;
  purpose: string;
  source: string;
}

export interface FluidBucket {
  hour: number;
  intake: number | null;
  urine: number | null;
  otherOutput: number | null;
  output: number | null;
  balance: number | null;
  cumulative: number | null;
}

export interface MonitorExtra {
  ibp: { sbp: Point[]; dbp: Point[]; map: Point[] } | null;
  cvp: Point[] | null;
  etco2: Point[] | null;
  unavailable: { param: string; reason: string }[];
  source: string;
}

export interface VentSupport {
  mode: string;
  params: { label: string; value: string }[];
  note: string;
  source: string;
}

export interface PriorStay {
  id: string;
  bed: string | null;
  admitTime: string | null;
  dischargeTime: string | null;
  diagnosis: string | null;
  note: string;
}

export interface PatientWorkspace {
  mode: "demo" | "real";
  labs: LabItem[];
  exams: ExamResult[];
  medications: Medication[];
  fluids: FluidBucket[];
  fluidTotals: {
    intake24: number | null; output24: number | null;
    balance24: number | null; urine24: number | null; coverageHours: number;
  };
  monitor: MonitorExtra;
  vent: VentSupport;
  /**
   * 评分可用性（M15）：GCS 有观测编码；RASS/疼痛/Braden 无观测编码与
   * 接口，恒未知不伪造（不显 0、不默认正常）。
   */
  scoreAvailability: {
    key: "gcs" | "rass" | "pain" | "braden";
    label: string;
    value: number | null;
    status: "available" | "unknown" | "not_connected";
  }[];
  priorStays: PriorStay[];
  /** 真实模式未接通项 / 演示模式说明，界面必须明示 */
  unavailable: string[];
}

export interface WorkspaceInput {
  mode: "demo" | "real";
  patient: Patient;
  stay: IcuStay;
  series: SeriesMap;
  interventions: Intervention[];
  /** 当前截面小时（演示 47；真实为快照 hour） */
  latestHour: number;
  /** 该患者全部住院记录（真实 detail.stays）；priorStays 只由此派生 */
  stays?: IcuStay[];
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function valueAt(points: Point[] | undefined, hour: number): number | null {
  if (!points?.length) return null;
  let best: Point | null = null;
  for (const p of points) {
    if (p.hour <= hour) best = p;
    else break;
  }
  return best ? best.value : points[0].value;
}

function hashCode(text: string): number {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

/** 各驱动维度严重度 0–1，由既有时序在该时刻的值确定性计算 */
function drivers(input: WorkspaceInput, hour: number) {
  const s = input.series;
  const temp = valueAt(s.temp, hour);
  const lactate = valueAt(s.lactate, hour);
  const creatinine = valueAt(s.creatinine, hour);
  const bilirubin = valueAt(s.bilirubin, hour);
  const platelets = valueAt(s.platelets, hour);
  const pf = valueAt(s.pfRatio, hour);
  const infection = clamp01(
    (temp === null ? 0.15 : clamp01((temp - 36.8) / 2.2)) * 0.5
    + (lactate === null ? 0.15 : clamp01((lactate - 1) / 3)) * 0.5,
  );
  const renal = creatinine === null ? 0.2 : clamp01((creatinine - 0.9) / 3.2);
  const liver = bilirubin === null ? renal * 0.5 : clamp01((bilirubin - 0.8) / 3);
  const cardiac = clamp01(
    (lactate === null ? 0.1 : clamp01((lactate - 1) / 3)) * 0.6
    + (/心|休克/.test((input.patient.diagnosis ?? "")) ? 0.45 : 0.05),
  );
  const resp = pf === null ? 0.2 : clamp01((350 - pf) / 260);
  const coag = platelets === null ? 0.2 : clamp01((210 - platelets) / 160);
  return {
    infection, renal, liver, cardiac, resp, coag,
    organ: clamp01(renal * 0.55 + liver * 0.45),
    general: clamp01(infection * 0.5 + renal * 0.3 + resp * 0.2),
  };
}

type Driver = keyof ReturnType<typeof drivers>;

interface LabDef {
  code: string; label: string; category: LabCategory; unit: string;
  ref: [number, number]; decimals: number;
  /** 严重度 0 与 1 时的取值，中间线性插值 */
  normal: number; sick: number; driver: Driver; link?: string;
}

const LAB_DEFS: LabDef[] = [
  { code: "wbc", label: "白细胞", category: "血常规", unit: "×10⁹/L", ref: [3.5, 9.5], decimals: 1, normal: 6.2, sick: 18.5, driver: "infection", link: "感染/脓毒症评估" },
  { code: "neu", label: "中性粒细胞%", category: "血常规", unit: "%", ref: [40, 75], decimals: 0, normal: 58, sick: 92, driver: "infection" },
  { code: "hgb", label: "血红蛋白", category: "血常规", unit: "g/L", ref: [115, 150], decimals: 0, normal: 132, sick: 92, driver: "general" },
  { code: "rbc", label: "红细胞", category: "血常规", unit: "×10¹²/L", ref: [3.8, 5.1], decimals: 2, normal: 4.4, sick: 3.1, driver: "general" },
  { code: "crp", label: "C反应蛋白", category: "炎症", unit: "mg/L", ref: [0, 10], decimals: 0, normal: 6, sick: 218, driver: "infection", link: "感染/脓毒症评估" },
  { code: "pct", label: "降钙素原", category: "炎症", unit: "ng/mL", ref: [0, 0.5], decimals: 2, normal: 0.08, sick: 12.6, driver: "infection", link: "细菌感染/脓毒症评估" },
  { code: "il6", label: "白介素-6", category: "炎症", unit: "pg/mL", ref: [0, 7], decimals: 0, normal: 4, sick: 486, driver: "infection" },
  { code: "pt", label: "凝血酶原时间", category: "凝血", unit: "s", ref: [11, 14.5], decimals: 1, normal: 12.4, sick: 19.8, driver: "coag", link: "SOFA 凝血项关联" },
  { code: "inr", label: "国际标准化比值", category: "凝血", unit: "", ref: [0.8, 1.2], decimals: 2, normal: 1.0, sick: 1.72, driver: "coag" },
  { code: "aptt", label: "活化部分凝血活酶时间", category: "凝血", unit: "s", ref: [25, 37], decimals: 0, normal: 30, sick: 52, driver: "coag" },
  { code: "fib", label: "纤维蛋白原", category: "凝血", unit: "g/L", ref: [2, 4], decimals: 1, normal: 3.1, sick: 1.4, driver: "coag" },
  { code: "ddimer", label: "D-二聚体", category: "凝血", unit: "mg/L", ref: [0, 0.5], decimals: 2, normal: 0.3, sick: 6.8, driver: "general" },
  { code: "alt", label: "谷丙转氨酶", category: "肝功能", unit: "U/L", ref: [9, 50], decimals: 0, normal: 28, sick: 186, driver: "liver", link: "SOFA 肝项关联" },
  { code: "ast", label: "谷草转氨酶", category: "肝功能", unit: "U/L", ref: [15, 40], decimals: 0, normal: 26, sick: 224, driver: "liver" },
  { code: "alb", label: "白蛋白", category: "肝功能", unit: "g/L", ref: [40, 55], decimals: 0, normal: 42, sick: 26, driver: "general" },
  { code: "prealb", label: "前白蛋白", category: "肝功能", unit: "mg/L", ref: [200, 400], decimals: 0, normal: 280, sick: 105, driver: "general" },
  { code: "glu", label: "血糖", category: "电解质", unit: "mmol/L", ref: [3.9, 6.1], decimals: 1, normal: 5.8, sick: 13.5, driver: "infection" },
  { code: "phos", label: "血磷", category: "电解质", unit: "mmol/L", ref: [0.85, 1.51], decimals: 2, normal: 1.1, sick: 0.55, driver: "general" },
  { code: "urea", label: "尿素", category: "肾功能", unit: "mmol/L", ref: [3.1, 8.0], decimals: 1, normal: 5.2, sick: 24.6, driver: "renal", link: "SOFA 肾项关联" },
  { code: "egfr", label: "估算肾小球滤过率", category: "肾功能", unit: "mL/min/1.73m²", ref: [90, 120], decimals: 0, normal: 96, sick: 18, driver: "renal" },
  { code: "ua", label: "尿酸", category: "肾功能", unit: "µmol/L", ref: [155, 357], decimals: 0, normal: 286, sick: 612, driver: "renal" },
  { code: "k", label: "钾", category: "电解质", unit: "mmol/L", ref: [3.5, 5.3], decimals: 1, normal: 4.1, sick: 5.9, driver: "renal" },
  { code: "na", label: "钠", category: "电解质", unit: "mmol/L", ref: [137, 147], decimals: 0, normal: 141, sick: 131, driver: "general" },
  { code: "cl", label: "氯", category: "电解质", unit: "mmol/L", ref: [99, 110], decimals: 0, normal: 104, sick: 112, driver: "general" },
  { code: "ca", label: "钙", category: "电解质", unit: "mmol/L", ref: [2.11, 2.52], decimals: 2, normal: 2.32, sick: 1.98, driver: "general" },
  { code: "mg", label: "镁", category: "电解质", unit: "mmol/L", ref: [0.75, 1.02], decimals: 2, normal: 0.88, sick: 0.62, driver: "general" },
  { code: "ph", label: "酸碱度", category: "血气", unit: "", ref: [7.35, 7.45], decimals: 2, normal: 7.41, sick: 7.24, driver: "general", link: "灌注/通气评估" },
  { code: "pao2", label: "PaO₂", category: "血气", unit: "mmHg", ref: [80, 100], decimals: 0, normal: 92, sick: 58, driver: "resp", link: "SOFA 呼吸项关联" },
  { code: "paco2", label: "PaCO₂", category: "血气", unit: "mmHg", ref: [35, 45], decimals: 0, normal: 40, sick: 54, driver: "resp" },
  { code: "hco3", label: "HCO₃⁻", category: "血气", unit: "mmol/L", ref: [22, 27], decimals: 1, normal: 24.5, sick: 16.8, driver: "general" },
  { code: "be", label: "碱剩余", category: "血气", unit: "mmol/L", ref: [-3, 3], decimals: 1, normal: 0.2, sick: -8.6, driver: "general" },
  { code: "ctni", label: "肌钙蛋白I", category: "心肌", unit: "ng/mL", ref: [0, 0.04], decimals: 3, normal: 0.012, sick: 2.84, driver: "cardiac" },
  { code: "bnp", label: "氨基末端脑钠肽前体", category: "心肌", unit: "pg/mL", ref: [0, 125], decimals: 0, normal: 86, sick: 6840, driver: "cardiac" },
  { code: "ckmb", label: "肌酸激酶同工酶", category: "心肌", unit: "U/L", ref: [0, 25], decimals: 0, normal: 14, sick: 118, driver: "cardiac" },
  { code: "myo", label: "肌红蛋白", category: "心肌", unit: "ng/mL", ref: [0, 72], decimals: 0, normal: 42, sick: 864, driver: "cardiac" },
];

const EXISTING_LABS: {
  code: MetricCode; category: LabCategory; link?: string;
}[] = [
  { code: "platelets", category: "血常规", link: "SOFA 凝血项" },
  { code: "bilirubin", category: "肝功能", link: "SOFA 肝项" },
  { code: "creatinine", category: "肾功能", link: "SOFA 肾项" },
  { code: "lactate", category: "乳酸", link: "脓毒症灌注评估" },
  { code: "pfRatio", category: "血气", link: "SOFA 呼吸项" },
];

function labHours(input: WorkspaceInput): number[] {
  const fromLactate = (input.series.lactate ?? []).map((p) => p.hour);
  if (fromLactate.length >= 3) return fromLactate;
  const hours: number[] = [];
  for (let h = 0; h <= input.latestHour; h += 6) hours.push(h);
  if (hours[hours.length - 1] !== input.latestHour) hours.push(input.latestHour);
  return hours;
}

function buildLabs(input: WorkspaceInput): LabItem[] {
  const demo = input.mode === "demo";
  const labs: LabItem[] = EXISTING_LABS.map(({ code, category, link }) => ({
    code, label: METRICS[code].label, category,
    unit: METRICS[code].unit, ref: METRICS[code].ref,
    decimals: METRICS[code].decimals,
    points: input.series[code] ?? [],
    source: demo ? "种子观测（DEMO）" : "适配层观测",
    link,
  }));
  if (!demo) return labs;
  const seed = hashCode(input.patient.id);
  const hours = labHours(input);
  for (const def of LAB_DEFS) {
    const points = hours.map((hour) => {
      // PaO₂ 与氧合指数/FiO₂ 同源派生：PaO₂ ≈ 氧合指数 × FiO₂，
      // 保证复算 PaO₂/FiO₂ 与种子氧合指数一致，不各派生一套
      if (def.code === "pao2") {
        const pf = valueAt(input.series.pfRatio, hour);
        const fio2 = valueAt(input.series.fio2, hour);
        if (pf !== null && fio2 !== null && fio2 >= 21 && fio2 <= 100) {
          return { hour, value: Math.round(pf * fio2 / 100) };
        }
      }
      const sev = drivers(input, hour)[def.driver];
      const jitter = Math.sin(seed % 17 + hour * 1.7 + def.code.length)
        * Math.abs(def.sick - def.normal) * 0.025;
      const raw = def.normal + (def.sick - def.normal) * sev + jitter;
      return { hour, value: Number((def.code === "be" ? raw : Math.max(0, raw)).toFixed(def.decimals)) };
    });
    labs.push({
      code: def.code, label: def.label, category: def.category,
      unit: def.unit, ref: def.ref, decimals: def.decimals, points,
      source: "DEMO 派生（由种子时序确定性生成）", link: def.link,
    });
  }
  return labs;
}

const ORGANISMS = ["肺炎克雷伯菌", "大肠埃希菌", "铜绿假单胞菌", "金黄色葡萄球菌", "鲍曼不动杆菌"];

function buildExams(input: WorkspaceInput): ExamResult[] {
  if (input.mode !== "demo") return [];
  const exams: ExamResult[] = [];
  const seed = hashCode(input.patient.id);
  const latest = input.latestHour;
  const infection = drivers(input, latest).infection;
  input.interventions.filter((i) => i.type === "culture").forEach((culture, idx) => {
    const age = latest - culture.startHour;
    if (age < 12) {
      exams.push({
        id: `exam-culture-${idx}`, category: "培养", title: "血培养（双瓶双侧）",
        hour: culture.startHour, result: "已送检，孵育中",
        conclusion: "待回报，不得据此排除感染", status: "待回报", source: "DEMO 派生",
      });
    } else if (infection >= 0.45) {
      const organism = ORGANISMS[(seed + idx) % ORGANISMS.length];
      exams.push({
        id: `exam-culture-${idx}`, category: "培养", title: "血培养（双瓶双侧）",
        hour: culture.startHour,
        result: `阳性：${organism}（初步鉴定，药敏待回报）`,
        conclusion: "与疑似感染事件关联，需结合临床复核抗感染方案",
        status: age >= 36 ? "已回报" : "初步回报", source: "DEMO 派生",
      });
    } else {
      exams.push({
        id: `exam-culture-${idx}`, category: "培养", title: "血培养（双瓶双侧）",
        hour: culture.startHour, result: "培养 48 小时无细菌生长",
        conclusion: "阴性结果不单独排除感染", status: "已回报", source: "DEMO 派生",
      });
    }
  });
  const resp = drivers(input, latest).resp;
  const chestHour = Math.max(0, latest - 18);
  exams.push({
    id: "exam-chest", category: "影像", title: "胸部 CT",
    hour: chestHour,
    result: resp >= 0.55
      ? "双肺多发斑片影及实变，伴胸腔积液"
      : resp >= 0.3 ? "双肺散在斑片影，部分实变" : "双肺纹理增粗，未见大片实变",
    conclusion: resp >= 0.3 ? "考虑肺部感染/渗出，需与氧合趋势联合判读" : "未见明确肺部感染征象",
    status: "已回报", source: "DEMO 派生",
  });
  if (/心|休克/.test((input.patient.diagnosis ?? ""))) {
    exams.push({
      id: "exam-ecg", category: "心电", title: "床旁心电图",
      hour: Math.max(0, latest - 6),
      result: "窦性心律，ST-T 改变",
      conclusion: "结合肌钙蛋白与血流动力学复核", status: "已回报", source: "DEMO 派生",
    });
    exams.push({
      id: "exam-echo", category: "超声", title: "床旁心脏超声",
      hour: Math.max(0, latest - 10),
      result: "左室收缩功能减低，下腔静脉变异度偏低",
      conclusion: "液体反应性需结合动态指标评估", status: "初步回报", source: "DEMO 派生",
    });
  }
  if (/腹腔|胆道/.test((input.patient.diagnosis ?? ""))) {
    exams.push({
      id: "exam-abdomen", category: "影像", title: "腹部 CT",
      hour: Math.max(0, latest - 22),
      result: "腹腔积液，胆道扩张伴胆囊壁增厚",
      conclusion: "感染源控制需外科/介入联合评估", status: "已回报", source: "DEMO 派生",
    });
  }
  if (/颅脑/.test((input.patient.diagnosis ?? ""))) {
    exams.push({
      id: "exam-head", category: "影像", title: "头颅 CT",
      hour: Math.max(0, latest - 14),
      result: "术后改变，脑水肿较前相仿",
      conclusion: "结合 GCS 与瞳孔变化复核", status: "已回报", source: "DEMO 派生",
    });
  }
  return exams.sort((a, b) => (b.hour ?? 0) - (a.hour ?? 0));
}

const VASO_TYPES = ["norepinephrine", "epinephrine", "dopamine", "dobutamine"];

function buildMedications(input: WorkspaceInput): Medication[] {
  const demo = input.mode === "demo";
  const meds: Medication[] = input.interventions
    .filter((i) => i.type === "antibiotic" || VASO_TYPES.includes(i.type))
    .map((i) => ({
      id: `med-${i.id}`, name: interventionLabel(i),
      category: i.type === "antibiotic" ? "抗感染" : "血管活性药",
      dose: i.dose !== null ? `${i.dose} ${i.doseUnit ?? ""}`.trim() : "剂量未知",
      route: i.type === "antibiotic" ? "静脉滴注" : "静脉泵入",
      frequency: i.type === "antibiotic" ? "按医嘱间隔" : "持续泵入",
      startHour: i.startHour, endHour: i.endHour, purpose: i.note,
      source: demo ? "种子干预记录（DEMO）" : "适配层干预记录",
    }));
  if (!demo) return meds;
  const latest = input.latestHour;
  const ventilated = input.interventions.some(
    (i) => i.type === "ventilation" && (i.endHour === null || i.endHour >= latest),
  );
  const platelets = valueAt(input.series.platelets, latest);
  const extra: Omit<Medication, "id" | "source">[] = [
    {
      name: "泮托拉唑", category: "抑酸护胃", dose: "40 mg", route: "静脉滴注",
      frequency: "qd", startHour: 0, endHour: null, purpose: "应激性溃疡预防",
    },
    platelets !== null && platelets < 50
      ? {
        name: "低分子肝素（暂停）", category: "VTE 预防", dose: "—", route: "皮下注射",
        frequency: "暂停", startHour: 0, endHour: Math.max(0, latest - 12),
        purpose: "血小板偏低，暂停药物预防并复核出血风险",
      }
      : {
        name: "低分子肝素", category: "VTE 预防", dose: "4000 IU", route: "皮下注射",
        frequency: "qd", startHour: 0, endHour: null, purpose: "静脉血栓栓塞预防",
      },
  ];
  if (ventilated) {
    extra.push(
      {
        name: "右美托咪定", category: "镇静", dose: "0.4 µg/kg/h", route: "静脉泵入",
        frequency: "持续泵入", startHour: 0, endHour: null, purpose: "机械通气镇静",
      },
      {
        name: "芬太尼", category: "镇痛", dose: "50 µg/h", route: "静脉泵入",
        frequency: "持续泵入", startHour: 0, endHour: null, purpose: "镇痛",
      },
    );
  }
  if (/心力衰竭|肺水肿|肾损伤/.test((input.patient.diagnosis ?? ""))) {
    extra.push({
      name: "呋塞米", category: "利尿", dose: "20 mg", route: "静脉注射",
      frequency: "q12h", startHour: 2, endHour: null, purpose: "容量管理",
    });
  }
  if (drivers(input, latest).infection >= 0.4) {
    extra.push({
      name: "胰岛素（微泵）", category: "血糖控制", dose: "2 U/h", route: "静脉泵入",
      frequency: "持续泵入", startHour: 6, endHour: null, purpose: "应激性高血糖控制",
    });
  }
  extra.forEach((med, idx) => meds.push({
    ...med, id: `med-demo-${idx}`, source: "DEMO 派生医嘱",
  }));
  return meds.sort((a, b) => a.startHour - b.startHour);
}

function buildFluids(input: WorkspaceInput): PatientWorkspace["fluids"] {
  const demo = input.mode === "demo";
  const urine = input.series.urine ?? [];
  const buckets = new Map<number, { urine: number; hours: number }>();
  for (const point of urine) {
    const bucket = Math.floor(point.hour / 4) * 4;
    const entry = buckets.get(bucket) ?? { urine: 0, hours: 0 };
    entry.urine += point.value;
    entry.hours += 1;
    buckets.set(bucket, entry);
  }
  const fluidIv = input.interventions.filter((i) => i.type === "fluid");
  let cumulative = 0;
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([hour, entry]) => {
    const urineMl = Math.round(entry.urine);
    if (!demo) {
      return {
        hour, intake: null, urine: urineMl, otherOutput: null,
        output: null, balance: null, cumulative: null,
      };
    }
    const resuscitating = fluidIv.some(
      (i) => hour >= i.startHour && hour <= (i.endHour ?? i.startHour),
    );
    const intake = Math.round((resuscitating ? 260 : 95) * entry.hours
      + Math.sin(hour * 0.9 + hashCode(input.patient.id) % 7) * 30);
    const otherOutput = Math.round(12 * entry.hours);
    const output = urineMl + otherOutput;
    const balance = intake - output;
    cumulative += balance;
    return { hour, intake, urine: urineMl, otherOutput, output, balance, cumulative };
  });
}

function buildMonitor(input: WorkspaceInput): MonitorExtra {
  const unavailable: { param: string; reason: string }[] = [];
  if (input.mode !== "demo") {
    return {
      ibp: null, cvp: null, etco2: null,
      unavailable: [
        { param: "IBP 有创动脉压", reason: "真实模式监护设备接口未接入，不编造" },
        { param: "CVP 中心静脉压", reason: "真实模式监护设备接口未接入，不编造" },
        { param: "EtCO₂ 呼气末二氧化碳", reason: "真实模式监护设备接口未接入，不编造" },
      ],
      source: "未接入",
    };
  }
  const latest = input.latestHour;
  const onVaso = input.interventions.some(
    (i) => VASO_TYPES.includes(i.type) && (i.endHour === null || i.endHour >= latest),
  );
  const ventilated = input.interventions.some(
    (i) => i.type === "ventilation" && (i.endHour === null || i.endHour >= latest),
  );
  const mapLatest = valueAt(input.series.map, latest);
  const hasArterialLine = onVaso || (mapLatest !== null && mapLatest < 68)
    || /休克/.test((input.patient.diagnosis ?? ""));
  const seed = hashCode(input.patient.id) % 11;
  let ibp: MonitorExtra["ibp"] = null;
  if (hasArterialLine) {
    const mapPoints = input.series.map ?? [];
    ibp = {
      map: mapPoints.map((p) => ({ hour: p.hour, value: Math.round(p.value + 2 + Math.sin(p.hour + seed)) })),
      sbp: (input.series.sbp ?? []).map((p) => ({ hour: p.hour, value: Math.round(p.value + 3) })),
      dbp: (input.series.dbp ?? []).map((p) => ({ hour: p.hour, value: Math.round(p.value + 1) })),
    };
  } else {
    unavailable.push({ param: "IBP 有创动脉压", reason: "未置动脉导管（DEMO 口径），以 NIBP 为准" });
  }
  let cvp: Point[] | null = null;
  if (hasArterialLine || /心力衰竭/.test((input.patient.diagnosis ?? ""))) {
    const base = /心力衰竭/.test((input.patient.diagnosis ?? "")) ? 14 : 9;
    cvp = (input.series.hr ?? []).map((p) => ({
      hour: p.hour,
      value: Number((base + Math.sin(p.hour * 0.7 + seed) * 1.8
        + drivers(input, p.hour).cardiac * 3).toFixed(1)),
    }));
  } else {
    unavailable.push({ param: "CVP 中心静脉压", reason: "未监测（DEMO 口径），不补值" });
  }
  let etco2: Point[] | null = null;
  if (ventilated) {
    etco2 = (input.series.rr ?? []).map((p) => ({
      hour: p.hour,
      value: Math.round(38 - Math.max(0, p.value - 16) * 0.7 + Math.sin(p.hour + seed) * 1.5),
    }));
  } else {
    unavailable.push({ param: "EtCO₂ 呼气末二氧化碳", reason: "未行有创通气（DEMO 口径），不补值" });
  }
  return { ibp, cvp, etco2, unavailable, source: "DEMO 模拟监护参数" };
}

function buildVent(input: WorkspaceInput): VentSupport {
  const latest = input.latestHour;
  const ventilated = input.interventions.some(
    (i) => i.type === "ventilation" && (i.endHour === null || i.endHour >= latest),
  );
  const fio2 = valueAt(input.series.fio2, latest);
  const rr = valueAt(input.series.rr, latest);
  if (input.mode !== "demo") {
    return {
      mode: ventilated ? "有创机械通气（适配层干预记录）" : "未记录有创通气",
      params: [
        { label: "FiO₂", value: fio2 === null ? "缺失" : `${Math.round(fio2)}%` },
        { label: "呼吸频率", value: rr === null ? "缺失" : `${Math.round(rr)} /min` },
      ],
      note: "呼吸机模式/PEEP/潮气量等参数接口未接入，不编造",
      source: "适配层干预与观测",
    };
  }
  if (!ventilated) {
    const flow = fio2 === null ? null : Math.max(1, Math.round((fio2 - 21) / 4));
    return {
      mode: fio2 !== null && fio2 >= 40 ? "高流量氧疗（DEMO）" : "鼻导管/面罩氧疗（DEMO）",
      params: [
        { label: "FiO₂", value: fio2 === null ? "缺失" : `${Math.round(fio2)}%` },
        { label: "氧流量", value: flow === null ? "缺失" : `${flow} L/min` },
        { label: "呼吸频率", value: rr === null ? "缺失" : `${Math.round(rr)} /min` },
      ],
      note: "氧疗方式由 FiO₂ 派生（DEMO），以床旁记录为准",
      source: "DEMO 派生",
    };
  }
  const resp = drivers(input, latest).resp;
  const ventParams = demoVentParams(valueAt(input.series.pfRatio, latest));
  return {
    mode: resp >= 0.5 ? "SIMV + PS（DEMO）" : "PSV（DEMO）",
    params: [
      { label: "FiO₂", value: fio2 === null ? "缺失" : `${Math.round(fio2)}%` },
      { label: "PEEP", value: `${ventParams.peep} cmH₂O` },
      { label: "潮气量", value: `${ventParams.vtMl} mL` },
      { label: "呼吸频率", value: rr === null ? "缺失" : `${Math.round(rr)} /min` },
      { label: "压力支持", value: `${Math.round(10 + resp * 6)} cmH₂O` },
    ],
    note: "呼吸机参数为 DEMO 派生，真实模式须接呼吸机接口",
    source: "DEMO 派生",
  };
}

/**
 * 历史住院只来自真实 detail.stays（已出科且非当前选中 stay），
 * 不再按患者 id 派生假历史；无 stays 输入时为空，不编造。
 */
function buildPriorStays(input: WorkspaceInput): PriorStay[] {
  return (input.stays ?? [])
    .filter((s) => s.id !== input.stay.id && s.dischargeTime)
    .map((s) => ({
      id: s.id,
      bed: s.bed,
      admitTime: s.admitTime,
      dischargeTime: s.dischargeTime ?? null,
      diagnosis: s.archetype && s.archetype !== "real"
        ? s.archetype.replace(/^历史住院：/, "") : null,
      note: input.mode === "demo"
        ? "历史住院（DEMO 种子）：不占当前床位，数据不与本次 stay 串联计算"
        : "历史住院（真实接口）：数据不与本次 stay 串联计算",
    }));
}

export function buildWorkspace(input: WorkspaceInput): PatientWorkspace {
  const fluids = buildFluids(input);
  const recent = fluids.filter((f) => f.hour > input.latestHour - 24);
  const sum = (pick: (f: FluidBucket) => number | null) => {
    const values = recent.map(pick).filter((v): v is number => v !== null);
    return values.length ? values.reduce((a, b) => a + b, 0) : null;
  };
  const intake24 = sum((f) => f.intake);
  const output24 = sum((f) => f.output);
  const unavailable = input.mode === "demo"
    ? ["扩展检验/检查/出入量/监护参数为 DEMO 派生，仅演示交互与口径"]
    : [
      "扩展检验（血常规/炎症/凝血/电解质/血气/心肌）接口未接入，仅显示适配层已有指标",
      "培养/影像检查结果接口未接入",
      "入量与非尿量出量接口未接入，仅显示尿量",
      "IBP/CVP/EtCO₂ 监护设备接口未接入",
      "非抗感染/血管活性药医嘱接口未接入",
      "CRRT 专有治疗/剂量/时长数据未接入，未知不显无",
      "RASS/疼痛/Braden 无观测编码与接口，未知不伪造",
      "脓毒症/感染性休克结构化事件未接入，只认后端评估，资料不足显数据不足",
    ];
  return {
    mode: input.mode,
    labs: buildLabs(input),
    exams: buildExams(input),
    medications: buildMedications(input),
    fluids,
    fluidTotals: {
      intake24, output24,
      balance24: intake24 !== null && output24 !== null ? intake24 - output24 : null,
      urine24: sum((f) => f.urine),
      // 覆盖按实际有尿量记录的小时数计（稀疏记录不得按 4h 桶冒充满覆盖）；
      // urine24 为实测合计，覆盖不足时不外推为完整 24h 量。
      coverageHours: Math.min(24, new Set(
        (input.series.urine ?? [])
          .filter((pt) => pt.hour > input.latestHour - 24
            && pt.hour <= input.latestHour)
          .map((pt) => Math.floor(pt.hour)),
      ).size),
    },
    monitor: buildMonitor(input),
    vent: buildVent(input),
    scoreAvailability: [
      (() => {
        // GCS 缺失显未知，禁止默认 15 分；截面后观测不取
        const points = (input.series.gcs ?? [])
          .filter((pt) => pt.hour <= input.latestHour);
        const value = points.length ? points[points.length - 1].value : null;
        return {
          key: "gcs" as const, label: "GCS", value,
          status: value === null ? "unknown" as const : "available" as const,
        };
      })(),
      { key: "rass" as const, label: "RASS", value: null, status: "not_connected" as const },
      { key: "pain" as const, label: "疼痛", value: null, status: "not_connected" as const },
      { key: "braden" as const, label: "Braden", value: null, status: "not_connected" as const },
    ],
    priorStays: buildPriorStays(input),
    unavailable,
  };
}

export function isAbnormal(value: number | null, ref: [number, number] | null): boolean {
  return value !== null && ref !== null && (value < ref[0] || value > ref[1]);
}

export function labLatest(item: LabItem): Point | null {
  return item.points.length ? item.points[item.points.length - 1] : null;
}

/** 乳酸清除率：首末对比，缺失返回 null 不编造 */
export function lactateClearance(points: Point[]): number | null {
  if (points.length < 2) return null;
  const first = points[0].value;
  const last = points[points.length - 1].value;
  if (first <= 0) return null;
  return Number((((first - last) / first) * 100).toFixed(0));
}

export type SepsisStatus =
  | "triggered" | "not-triggered" | "pending" | "insufficient" | "review";

export const SEPSIS_STATUS_LABEL: Record<SepsisStatus, string> = {
  triggered: "已触发",
  "not-triggered": "未触发",
  pending: "待评估",
  insufficient: "数据不足",
  review: "需人工复核",
};

export interface SepsisStatusInput {
  triggered: boolean;
  /** 培养-抗生素配对的疑似感染事件在评估窗内 */
  paired: boolean;
  /** 评估窗内有感染弱信号（未配对） */
  hasEpisode: boolean;
  sofaComplete: boolean;
  missing: string[];
  earlyWarningLevel: RiskLevel;
  /** 真实模式 Java 后端权威判定；undefined = 无后端评估（演示） */
  backendSepsis?: boolean | null;
}

/**
 * 脓毒症专科状态分类（规则筛查状态，非 Sepsis-3 诊断）：
 * 真实模式只认后端；演示按本地规则证据链分类。
 */
export function classifySepsisStatus(
  input: SepsisStatusInput,
): { status: SepsisStatus; reason: string } {
  if (input.backendSepsis !== undefined) {
    if (input.backendSepsis === true) {
      return { status: "triggered", reason: "Java 后端评估触发（权威），需床旁复核" };
    }
    if (input.backendSepsis === false) {
      return { status: "not-triggered", reason: "Java 后端评估未触发（权威）" };
    }
    return { status: "insufficient", reason: "Java 后端评估不可用/数据不足，不用本地规则冒充" };
  }
  if (input.triggered) {
    return { status: "triggered", reason: "疑似感染配对合并 SOFA 升高 ≥2（规则筛查）" };
  }
  if (input.paired && (input.earlyWarningLevel === "high" || input.earlyWarningLevel === "warn")) {
    return { status: "review", reason: "疑似感染配对且趋势预警明显，尚未达触发阈值，需人工复核" };
  }
  if (input.paired && !input.sofaComplete) {
    return { status: "insufficient", reason: `疑似感染已配对但评分数据不完整（${input.missing.join("、") || "SOFA 不完整"}），无法判定` };
  }
  if (input.paired || input.hasEpisode) {
    return { status: "pending", reason: input.paired
      ? "疑似感染配对在评估窗内，SOFA 升高未达 2 分，持续评估"
      : "感染弱信号（培养/抗生素未配对），待补齐配对证据" };
  }
  if (!input.sofaComplete) {
    return { status: "insufficient", reason: "评分数据不完整且无感染事件记录，不能判定为未触发" };
  }
  return { status: "not-triggered", reason: "评估窗内无疑似感染事件，评分完整" };
}

export interface OverviewStatsInput {
  risk: RiskLevel;
  medicalGroup: string | null;
  sepsisTriggered: boolean;
  /** 任一器官子分 ≥2 视为器官异常；null 子分不算正常也不算异常，单独计不完整 */
  organScores: (number | null)[];
  sofaComplete: boolean;
  pendingAlertCount: number;
}

export interface OverviewStats {
  /** 总床位未知为 null（上游未给），空床/使用率随之未知 */
  totalBeds: number | null;
  occupied: number;
  emptyBeds: number | null;
  /** 列表被截断（已加载 < 总数）：分类计数仅按已加载统计，须明示 */
  truncated: boolean;
  loadedCount: number;
  usageRate: number | null;
  highRisk: number;
  sepsisAlerts: number;
  organAbnormal: number;
  sofaIncomplete: number;
  pendingAlerts: number;
  groupDistribution: { group: string; count: number; highRisk: number }[];
}

export function computeOverviewStats(
  items: OverviewStatsInput[],
  totalBeds: number | null,
  /** 接口 total（全量在院数）；列表截断时在院/空床/使用率按 total 算 */
  totalCount?: number | null,
): OverviewStats {
  const occupied = totalCount !== null && totalCount !== undefined
    && Number.isFinite(totalCount) && totalCount >= items.length
    ? totalCount : items.length;
  const groups = new Map<string, { group: string; count: number; highRisk: number }>();
  for (const item of items) {
    const group = cleanGroupLabel(item.medicalGroup) ?? "医疗组未知";
    const entry = groups.get(group) ?? { group, count: 0, highRisk: 0 };
    entry.count += 1;
    if (item.risk === "high") entry.highRisk += 1;
    groups.set(group, entry);
  }
  return {
    totalBeds,
    occupied,
    emptyBeds: totalBeds === null ? null : Math.max(0, totalBeds - occupied),
    usageRate: totalBeds !== null && totalBeds > 0
      ? Math.round((occupied / totalBeds) * 100) : null,
    truncated: occupied > items.length,
    loadedCount: items.length,
    highRisk: items.filter((i) => i.risk === "high").length,
    sepsisAlerts: items.filter((i) => i.sepsisTriggered).length,
    organAbnormal: items.filter(
      (i) => i.organScores.some((s) => s !== null && s >= 2),
    ).length,
    sofaIncomplete: items.filter((i) => !i.sofaComplete).length,
    pendingAlerts: items.reduce((sum, i) => sum + i.pendingAlertCount, 0),
    groupDistribution: [...groups.values()].sort((a, b) => b.count - a.count),
  };
}

export interface AbnormalEvent {
  hour: number;
  label: string;
  value: number;
  unit: string;
  decimals: number;
  direction: "high" | "low";
}

/** 异常事件标记：只记「由正常转异常」的时刻，避免逐小时刷屏 */
export function abnormalEvents(params: {
  label: string; unit: string; decimals: number;
  ref: [number, number] | null; points: Point[];
}[]): AbnormalEvent[] {
  const events: AbnormalEvent[] = [];
  for (const param of params) {
    if (!param.ref) continue;
    let wasAbnormal = false;
    for (const point of param.points) {
      const abnormal = isAbnormal(point.value, param.ref);
      if (abnormal && !wasAbnormal) {
        events.push({
          hour: point.hour, label: param.label, value: point.value,
          unit: param.unit, decimals: param.decimals,
          direction: point.value > param.ref[1] ? "high" : "low",
        });
      }
      wasAbnormal = abnormal;
    }
  }
  return events.sort((a, b) => b.hour - a.hour);
}
