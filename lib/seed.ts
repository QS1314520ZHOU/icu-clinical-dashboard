/**
 * 确定性模拟种子数据（非真实数据、非 MIMIC 数据）。
 * 结构对齐 MIMIC-IV：patients / icu_stays / observations（chartevents+labevents）/ interventions。
 * 12 名患者当前 stay × 48 小时：生命体征逐小时，检验每 6 小时，GCS 每 2 小时。
 * 另有 3 名患者（p04/p09/p12）各一条历史 stay（已出科、不同床位/时段，
 * 观测 hour 为该 stay 入科后小时、time 为历史绝对时间，独立确定性生成，
 * 不占当前床位、不与当前 stay 串联计算）。
 * 故事线覆盖：稳定、脓毒症恶化、脓毒症恢复、呼吸衰竭、心源性休克、肾衰竭、神经重症等。
 * 同一种子每次生成结果完全一致（mulberry32 PRNG）。
 */
import { METRICS, type IcuStay, type Intervention, type MetricCode, type Observation, type Patient } from "./types";

export const ANCHOR_TIME = "2026-12-23T08:00:00+08:00";
export const TOTAL_BEDS = 14;
export const WINDOW_HOURS = 48;

export function hourToTime(hour: number): string {
  return new Date(new Date(ANCHOR_TIME).getTime() + hour * 3600_000).toISOString();
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Keyframes = [number, number][];
type Trajectory = Partial<Record<MetricCode, Keyframes>>;

interface Profile {
  name: string; age: number; sex: "男" | "女"; diagnosis: string;
  archetype: string; priorDays: number;
  traj: Trajectory;
  interventions: Omit<Intervention, "id" | "stayId">[];
  /** 完全缺失的指标（演示缺失处理） */
  missingMetrics?: MetricCode[];
}

const iv = (
  type: Intervention["type"], label: string, startHour: number,
  endHour: number | null, dose: number | null, doseUnit: string | null, note: string,
): Omit<Intervention, "id" | "stayId"> => ({ type, label, startHour, endHour, dose, doseUnit, note });

const PROFILES: Profile[] = [
  {
    name: "王建国", age: 68, sex: "男", diagnosis: "肺部感染、脓毒性休克", archetype: "脓毒症恶化", priorDays: 2,
    traj: {
      hr: [[0, 96], [10, 108], [20, 122], [32, 128], [47, 124]],
      sbp: [[0, 118], [10, 108], [20, 96], [32, 88], [47, 92]],
      map: [[0, 82], [10, 74], [20, 66], [32, 61], [47, 64]],
      rr: [[0, 20], [10, 24], [20, 28], [32, 30], [47, 28]],
      spo2: [[0, 96], [10, 94], [20, 92], [32, 91], [47, 92]],
      temp: [[0, 37.8], [10, 38.6], [20, 39.1], [32, 38.7], [47, 38.4]],
      gcs: [[0, 14], [10, 13], [20, 12], [32, 10], [47, 11]],
      lactate: [[0, 1.6], [12, 2.4], [24, 3.6], [36, 4.4], [47, 4.1]],
      creatinine: [[0, 1.1], [12, 1.5], [24, 2.1], [36, 2.7], [47, 2.9]],
      bilirubin: [[0, 0.9], [24, 1.6], [47, 2.3]],
      platelets: [[0, 186], [12, 152], [24, 118], [36, 92], [47, 84]],
      pfRatio: [[0, 320], [12, 268], [24, 210], [36, 176], [47, 188]],
      urine: [[0, 55], [12, 42], [24, 28], [36, 18], [47, 16]],
      fio2: [[0, 32], [24, 45], [47, 50]],
    },
    interventions: [
      iv("culture", "血培养", 11, 11, null, null, "双瓶双侧"),
      iv("antibiotic", "哌拉西林他唑巴坦", 12, null, 4.5, "g q8h", "疑似感染后首剂"),
      iv("fluid", "晶体液复苏", 12, 18, 30, "mL/kg", "6 小时内完成"),
      iv("norepinephrine", "去甲肾上腺素", 26, null, 0.14, "µg/kg/min", "MAP 未达 65 后启用"),
      iv("ventilation", "有创机械通气", 30, null, null, null, "氧合恶化后插管"),
    ],
  },
  {
    name: "李秀英", age: 74, sex: "女", diagnosis: "术后监护（髋关节置换）", archetype: "稳定", priorDays: 1,
    traj: {
      hr: [[0, 82], [47, 76]], sbp: [[0, 132], [47, 126]], map: [[0, 92], [47, 88]],
      rr: [[0, 16], [47, 15]], spo2: [[0, 97], [47, 98]], temp: [[0, 37.1], [47, 36.8]],
      gcs: [[0, 15], [47, 15]], lactate: [[0, 1.1], [47, 0.9]],
      creatinine: [[0, 0.9], [47, 0.8]], bilirubin: [[0, 0.7], [47, 0.6]],
      platelets: [[0, 232], [47, 248]], pfRatio: [[0, 410], [47, 430]],
      urine: [[0, 68], [47, 75]], fio2: [[0, 24], [47, 21]],
    },
    interventions: [],
  },
  {
    name: "张伟", age: 55, sex: "男", diagnosis: "重症肺炎、ARDS", archetype: "呼吸衰竭", priorDays: 4,
    traj: {
      hr: [[0, 112], [24, 118], [47, 110]], sbp: [[0, 124], [47, 118]], map: [[0, 84], [47, 80]],
      rr: [[0, 26], [47, 24]], spo2: [[0, 90], [24, 89], [47, 91]],
      temp: [[0, 38.2], [47, 37.6]], gcs: [[0, 11], [47, 12]],
      lactate: [[0, 1.9], [47, 1.7]], creatinine: [[0, 1.0], [47, 1.1]],
      bilirubin: [[0, 0.8], [47, 0.9]], platelets: [[0, 210], [47, 196]],
      pfRatio: [[0, 132], [24, 118], [47, 145]], urine: [[0, 48], [47, 52]],
      fio2: [[0, 70], [47, 65]],
    },
    interventions: [
      iv("ventilation", "有创机械通气", 0, null, null, null, "肺保护性通气"),
      iv("antibiotic", "美罗培南", 0, null, 1, "g q8h", "入科前已启用"),
    ],
  },
  {
    name: "刘芳", age: 61, sex: "女", diagnosis: "腹腔感染、脓毒症（恢复中）", archetype: "脓毒症恢复", priorDays: 5,
    traj: {
      hr: [[0, 118], [12, 110], [24, 100], [47, 92]],
      sbp: [[0, 98], [12, 104], [24, 112], [47, 118]],
      map: [[0, 66], [12, 71], [24, 76], [47, 80]],
      rr: [[0, 25], [24, 21], [47, 19]], spo2: [[0, 93], [47, 96]],
      temp: [[0, 38.8], [24, 37.9], [47, 37.3]], gcs: [[0, 13], [24, 14], [47, 15]],
      lactate: [[0, 3.2], [12, 2.5], [24, 1.8], [47, 1.3]],
      creatinine: [[0, 1.9], [24, 1.5], [47, 1.2]], bilirubin: [[0, 1.8], [47, 1.2]],
      platelets: [[0, 128], [24, 156], [47, 188]], pfRatio: [[0, 252], [47, 330]],
      urine: [[0, 26], [24, 44], [47, 62]], fio2: [[0, 40], [47, 28]],
    },
    interventions: [
      iv("culture", "血培养", 1, 1, null, null, "入科复查"),
      iv("antibiotic", "头孢哌酮舒巴坦", 1, null, 3, "g q8h", "按药敏调整"),
      iv("norepinephrine", "去甲肾上腺素", 0, 16, 0.06, "µg/kg/min", "第 16 小时停用"),
    ],
  },
  {
    name: "陈强", age: 70, sex: "男", diagnosis: "急性心肌梗死、心源性休克", archetype: "心源性休克", priorDays: 2,
    traj: {
      hr: [[0, 104], [24, 98], [47, 94]], sbp: [[0, 92], [24, 96], [47, 100]],
      map: [[0, 63], [24, 66], [47, 69]], rr: [[0, 22], [47, 20]],
      spo2: [[0, 93], [47, 95]], temp: [[0, 36.9], [47, 36.7]],
      gcs: [[0, 14], [47, 14]], lactate: [[0, 3.8], [24, 2.9], [47, 2.2]],
      creatinine: [[0, 1.6], [47, 1.8]], bilirubin: [[0, 1.4], [47, 1.6]],
      platelets: [[0, 198], [47, 184]], pfRatio: [[0, 286], [47, 310]],
      urine: [[0, 24], [47, 34]], fio2: [[0, 36], [47, 30]],
    },
    interventions: [
      iv("norepinephrine", "去甲肾上腺素", 0, null, 0.18, "µg/kg/min", "持续泵入"),
    ],
  },
  {
    name: "赵敏", age: 47, sex: "女", diagnosis: "急性肾损伤（横纹肌溶解）", archetype: "肾衰竭", priorDays: 3,
    traj: {
      hr: [[0, 92], [47, 88]], sbp: [[0, 138], [47, 132]], map: [[0, 96], [47, 92]],
      rr: [[0, 18], [47, 17]], spo2: [[0, 97], [47, 97]], temp: [[0, 37.0], [47, 36.9]],
      gcs: [[0, 15], [47, 15]], lactate: [[0, 1.4], [47, 1.2]],
      creatinine: [[0, 2.4], [12, 3.1], [24, 3.9], [36, 4.4], [47, 3.8]],
      bilirubin: [[0, 0.6], [47, 0.7]], platelets: [[0, 264], [47, 252]],
      pfRatio: [[0, 396], [47, 388]], urine: [[0, 22], [24, 12], [36, 8], [47, 14]],
      fio2: [[0, 21], [47, 21]],
    },
    interventions: [iv("rrt", "连续肾脏替代治疗", 36, null, null, null, "高钾、少尿")],
  },
  {
    name: "周杰", age: 39, sex: "男", diagnosis: "颅脑外伤术后", archetype: "神经重症", priorDays: 3,
    traj: {
      hr: [[0, 78], [47, 82]], sbp: [[0, 128], [47, 122]], map: [[0, 90], [47, 86]],
      rr: [[0, 16], [47, 16]], spo2: [[0, 98], [47, 98]], temp: [[0, 37.4], [47, 37.2]],
      gcs: [[0, 7], [24, 8], [47, 9]], lactate: [[0, 1.3], [47, 1.1]],
      creatinine: [[0, 0.8], [47, 0.9]], bilirubin: [[0, 0.5], [47, 0.6]],
      platelets: [[0, 176], [47, 168]], pfRatio: [[0, 356], [47, 342]],
      urine: [[0, 72], [47, 66]], fio2: [[0, 30], [47, 28]],
    },
    interventions: [iv("ventilation", "有创机械通气", 0, null, null, null, "气道保护")],
  },
  {
    name: "吴静", age: 66, sex: "女", diagnosis: "胆道感染、脓毒症", archetype: "脓毒症中度", priorDays: 1,
    traj: {
      hr: [[0, 98], [12, 106], [24, 112], [47, 108]],
      sbp: [[0, 116], [12, 108], [24, 102], [47, 106]],
      map: [[0, 80], [12, 74], [24, 69], [47, 72]],
      rr: [[0, 19], [24, 24], [47, 22]], spo2: [[0, 96], [47, 94]],
      temp: [[0, 37.6], [12, 38.4], [24, 38.9], [47, 38.2]],
      gcs: [[0, 15], [24, 14], [47, 14]],
      lactate: [[0, 1.2], [12, 1.8], [24, 2.6], [47, 2.3]],
      creatinine: [[0, 0.9], [24, 1.4], [47, 1.5]], bilirubin: [[0, 2.6], [24, 3.4], [47, 3.1]],
      platelets: [[0, 224], [24, 172], [47, 158]], pfRatio: [[0, 368], [47, 322]],
      urine: [[0, 52], [24, 36], [47, 40]], fio2: [[0, 24], [47, 28]],
    },
    interventions: [
      iv("culture", "血培养", 9, 9, null, null, "寒战后抽取"),
      iv("antibiotic", "哌拉西林他唑巴坦", 10, null, 4.5, "g q8h", "疑似感染后首剂"),
    ],
  },
  {
    name: "郑海峰", age: 58, sex: "男", diagnosis: "肺炎（拔管后观察）", archetype: "恢复", priorDays: 6,
    traj: {
      hr: [[0, 96], [24, 88], [47, 84]], sbp: [[0, 122], [47, 120]], map: [[0, 84], [47, 82]],
      rr: [[0, 21], [47, 18]], spo2: [[0, 94], [47, 96]], temp: [[0, 37.7], [47, 37.0]],
      gcs: [[0, 15], [47, 15]], lactate: [[0, 1.5], [47, 1.0]],
      creatinine: [[0, 1.0], [47, 0.9]], bilirubin: [[0, 0.8], [47, 0.7]],
      platelets: [[0, 286], [47, 312]], pfRatio: [[0, 298], [47, 356]],
      urine: [[0, 58], [47, 70]], fio2: [[0, 32], [47, 24]],
    },
    interventions: [iv("antibiotic", "左氧氟沙星", 0, 30, 0.5, "g qd", "第 30 小时停用")],
  },
  {
    name: "孙丽华", age: 81, sex: "女", diagnosis: "心力衰竭、肺水肿", archetype: "关注", priorDays: 2,
    traj: {
      hr: [[0, 98], [47, 94]], sbp: [[0, 146], [47, 138]], map: [[0, 100], [47, 95]],
      rr: [[0, 23], [47, 21]], spo2: [[0, 92], [47, 94]], temp: [[0, 36.8], [47, 36.7]],
      gcs: [[0, 14], [47, 15]], lactate: [[0, 1.7], [47, 1.4]],
      creatinine: [[0, 1.4], [47, 1.3]], bilirubin: [[0, 1.0], [47, 0.9]],
      platelets: [[0, 208], [47, 216]], pfRatio: [[0, 264], [47, 296]],
      urine: [[0, 38], [47, 46]], fio2: [[0, 36], [47, 30]],
    },
    interventions: [],
    missingMetrics: ["bilirubin"],
  },
  {
    name: "胡斌", age: 52, sex: "男", diagnosis: "多发伤术后监护", archetype: "稳定", priorDays: 1,
    traj: {
      hr: [[0, 90], [47, 84]], sbp: [[0, 124], [47, 120]], map: [[0, 86], [47, 84]],
      rr: [[0, 17], [47, 16]], spo2: [[0, 97], [47, 98]], temp: [[0, 37.2], [47, 36.9]],
      gcs: [[0, 14], [24, 15], [47, 15]], lactate: [[0, 1.8], [47, 1.1]],
      creatinine: [[0, 1.0], [47, 0.9]], bilirubin: [[0, 0.7], [47, 0.6]],
      platelets: [[0, 168], [47, 194]], pfRatio: [[0, 372], [47, 398]],
      urine: [[0, 62], [47, 71]], fio2: [[0, 26], [47, 21]],
    },
    interventions: [],
  },
  {
    name: "林小梅", age: 63, sex: "女", diagnosis: "流感肺炎、脓毒症", archetype: "脓毒症合并呼吸衰竭", priorDays: 3,
    traj: {
      hr: [[0, 108], [12, 116], [24, 124], [47, 126]],
      sbp: [[0, 110], [12, 102], [24, 94], [47, 90]],
      map: [[0, 76], [12, 70], [24, 64], [47, 62]],
      rr: [[0, 24], [24, 29], [47, 30]], spo2: [[0, 93], [24, 90], [47, 89]],
      temp: [[0, 38.4], [24, 39.0], [47, 38.6]], gcs: [[0, 13], [24, 11], [47, 10]],
      lactate: [[0, 2.0], [12, 2.7], [24, 3.5], [47, 3.9]],
      creatinine: [[0, 1.2], [24, 1.9], [47, 2.4]], bilirubin: [[0, 1.1], [47, 1.9]],
      platelets: [[0, 164], [24, 122], [47, 98]], pfRatio: [[0, 238], [24, 172], [47, 148]],
      urine: [[0, 40], [24, 26], [47, 20]], fio2: [[0, 45], [47, 60]],
    },
    interventions: [
      iv("culture", "血培养", 5, 5, null, null, "入科后复查"),
      iv("antibiotic", "美罗培南", 6, null, 1, "g q8h", "升级抗感染"),
      iv("ventilation", "有创机械通气", 18, null, null, null, "氧合恶化后插管"),
      iv("norepinephrine", "去甲肾上腺素", 34, null, 0.09, "µg/kg/min", "MAP 未达 65 后启用"),
    ],
  },
];


/** 历史住院（已出科）：与当前 stay 独立生成，source 仍为 seed（DEMO）。 */
interface HistoricalSpec {
  patientIndex: number; stayId: string; bed: string; diagnosis: string;
  /** 历史入科在当前入科之前的天数 */
  admitDaysBeforeCurrent: number; hours: number;
  traj: Trajectory;
  interventions: Omit<Intervention, "id" | "stayId">[];
}

const HISTORICAL_SPECS: HistoricalSpec[] = [
  {
    patientIndex: 3, stayId: "s04-h1", bed: "ICU-11",
    diagnosis: "腹腔感染（首次入科）", admitDaysBeforeCurrent: 26, hours: 40,
    traj: {
      hr: [[0, 118], [18, 108], [39, 96]], sbp: [[0, 96], [39, 116]],
      map: [[0, 64], [18, 70], [39, 78]], rr: [[0, 25], [39, 19]],
      spo2: [[0, 93], [39, 96]], temp: [[0, 38.9], [39, 37.4]],
      gcs: [[0, 13], [39, 15]], lactate: [[0, 3.4], [18, 2.2], [39, 1.4]],
      creatinine: [[0, 2.0], [39, 1.3]], bilirubin: [[0, 1.9], [39, 1.2]],
      platelets: [[0, 118], [39, 176]], pfRatio: [[0, 238], [39, 332]],
      urine: [[0, 24], [39, 58]], fio2: [[0, 42], [39, 28]],
    },
    interventions: [
      iv("culture", "血培养", 2, 2, null, null, "首次入科抽取"),
      iv("antibiotic", "哌拉西林他唑巴坦", 3, 36, 4.5, "g q8h", "首次入科抗感染"),
      iv("fluid", "晶体液复苏", 3, 9, 30, "mL/kg", "首次入科复苏"),
      iv("norepinephrine", "去甲肾上腺素", 4, 18, 0.07, "µg/kg/min", "第 18 小时停用"),
    ],
  },
  {
    patientIndex: 8, stayId: "s09-h1", bed: "ICU-13",
    diagnosis: "肺炎（首次入科）", admitDaysBeforeCurrent: 26, hours: 48,
    traj: {
      hr: [[0, 106], [24, 98], [47, 88]], sbp: [[0, 112], [47, 122]],
      map: [[0, 74], [47, 84]], rr: [[0, 26], [47, 19]],
      spo2: [[0, 91], [24, 93], [47, 95]], temp: [[0, 38.5], [47, 37.2]],
      gcs: [[0, 13], [47, 15]], lactate: [[0, 2.3], [47, 1.1]],
      creatinine: [[0, 1.3], [47, 0.9]], bilirubin: [[0, 1.0], [47, 0.7]],
      platelets: [[0, 196], [47, 268]], pfRatio: [[0, 176], [24, 238], [47, 308]],
      urine: [[0, 36], [47, 66]], fio2: [[0, 55], [47, 30]],
    },
    interventions: [
      iv("ventilation", "有创机械通气", 0, 30, null, null, "第 30 小时拔管"),
      iv("culture", "血培养", 1, 1, null, null, "首次入科抽取"),
      iv("antibiotic", "头孢哌酮舒巴坦", 2, 44, 3, "g q8h", "首次入科抗感染"),
    ],
  },
  {
    patientIndex: 11, stayId: "s12-h1", bed: "ICU-08",
    diagnosis: "重症肺炎（首次入科）", admitDaysBeforeCurrent: 34, hours: 36,
    traj: {
      hr: [[0, 114], [35, 98]], sbp: [[0, 104], [35, 118]],
      map: [[0, 70], [35, 80]], rr: [[0, 26], [35, 20]],
      spo2: [[0, 92], [35, 95]], temp: [[0, 38.7], [35, 37.5]],
      gcs: [[0, 13], [35, 15]], lactate: [[0, 2.8], [35, 1.5]],
      creatinine: [[0, 1.5], [35, 1.1]], bilirubin: [[0, 1.3], [35, 0.9]],
      platelets: [[0, 148], [35, 204]], pfRatio: [[0, 204], [35, 316]],
      urine: [[0, 30], [35, 56]], fio2: [[0, 48], [35, 30]],
    },
    interventions: [
      iv("culture", "血培养", 2, 2, null, null, "首次入科抽取"),
      iv("antibiotic", "美罗培南", 3, 33, 1, "g q8h", "首次入科抗感染"),
      iv("ventilation", "有创机械通气", 6, 28, null, null, "第 28 小时拔管"),
    ],
  },
];

const HOURLY: MetricCode[] = ["hr", "sbp", "map", "rr", "spo2", "temp", "urine", "fio2"];
const LABS: MetricCode[] = ["lactate", "creatinine", "bilirubin", "platelets", "pfRatio"];
const NOISE: Partial<Record<MetricCode, number>> = {
  hr: 3, sbp: 4, map: 3, rr: 1, spo2: 0.6, temp: 0.12, urine: 5, fio2: 0,
  lactate: 0.12, creatinine: 0.05, bilirubin: 0.08, platelets: 6, pfRatio: 9, gcs: 0,
};

function interp(points: Keyframes, hour: number): number {
  if (hour <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    if (hour <= points[i][0]) {
      const [h0, v0] = points[i - 1];
      const [h1, v1] = points[i];
      return v0 + ((v1 - v0) * (hour - h0)) / (h1 - h0);
    }
  }
  return points[points.length - 1][1];
}

export interface SeedData {
  patients: Patient[];
  stays: IcuStay[];
  observations: Observation[];
  interventions: Intervention[];
}

/** 医疗组与责任医生（演示分配，确定性；真实模式走适配器映射，无则未知） */
const MEDICAL_GROUPS = ["重症一组", "重症二组", "重症三组"];
const BED_DOCTORS = [
  "陈志远", "王晓梅", "刘建军", "张丽华", "李国强", "赵雪",
  "周文斌", "吴海燕", "郑天明", "孙玉兰", "胡志刚", "林雅琴",
];


/** 单 stay 观测生成：生命体征逐小时、GCS 每 2 小时、检验每 6 小时并补末次。 */
function emitObservations(args: {
  observations: Observation[]; stayId: string; traj: Trajectory;
  hours: number; rand: () => number;
  timeOfHour: (hour: number) => string; missing: Set<MetricCode>;
}): void {
  const { observations, stayId, traj, hours, rand, timeOfHour, missing } = args;
  const push = (code: MetricCode, hour: number) => {
    const points = traj[code];
    if (!points || missing.has(code)) return;
    const noise = (rand() * 2 - 1) * (NOISE[code] ?? 0);
    let value = interp(points, hour) + noise;
    if (code === "spo2") value = Math.min(100, value);
    if (code === "urine" || code === "platelets") value = Math.max(0, value);
    value = Number(value.toFixed(METRICS[code].decimals));
    observations.push({
      stayId, code, hour, time: timeOfHour(hour),
      value, unit: METRICS[code].unit, source: "seed",
    });
    // 舒张压由 MAP 与收缩压推导：DBP ≈ (3×MAP − SBP) / 2
    if (code === "map" && traj.sbp) {
      observations.push({
        stayId, code: "dbp", hour, time: timeOfHour(hour),
        value: Math.round((3 * value - interp(traj.sbp, hour)) / 2),
        unit: "mmHg", source: "seed",
      });
    }
  };
  for (let hour = 0; hour < hours; hour++) {
    for (const code of HOURLY) push(code, hour);
    if (hour % 2 === 0) push("gcs", hour);
    if (hour % 6 === 0) for (const code of LABS) push(code, hour);
  }
  // 末次检验补到最后一小时，保证截面「当前值」新鲜
  if ((hours - 1) % 6 !== 0) for (const code of LABS) push(code, hours - 1);
}

export function generateSeed(): SeedData {
  const patients: Patient[] = [];
  const stays: IcuStay[] = [];
  const observations: Observation[] = [];
  const interventions: Intervention[] = [];

  PROFILES.forEach((profile, idx) => {
    const patientId = `p${String(idx + 1).padStart(2, "0")}`;
    const stayId = `s${String(idx + 1).padStart(2, "0")}`;
    const bed = `ICU-${String(idx + 1).padStart(2, "0")}`;
    patients.push({
      id: patientId, name: profile.name, age: profile.age, sex: profile.sex,
      diagnosis: profile.diagnosis,
      medicalGroup: MEDICAL_GROUPS[idx % MEDICAL_GROUPS.length],
      bedDoctor: BED_DOCTORS[idx],
      admissionNo: `ZY2026${String(10801 + idx * 37)}`,
      cardTags: [
        ...(profile.priorDays <= 1
          ? [{ label: "新入", level: "info" as const, tooltip: "入科 1 天内" }] : []),
        ...(profile.diagnosis.includes("术后")
          ? [{ label: "术后", level: "info" as const, tooltip: "术后监护" }] : []),
      ],
    });
    stays.push({
      id: stayId, patientId, bed, archetype: profile.archetype,
      admitTime: new Date(new Date(ANCHOR_TIME).getTime() - profile.priorDays * 86400_000).toISOString(),
    });

    emitObservations({
      observations, stayId, traj: profile.traj, hours: WINDOW_HOURS,
      rand: mulberry32(20261225 + idx * 7919),
      timeOfHour: hourToTime,
      missing: new Set(profile.missingMetrics ?? []),
    });

    profile.interventions.forEach((item, i) => {
      interventions.push({ ...item, id: `${stayId}-iv${i + 1}`, stayId });
    });
  });

  // 历史 stay：独立 PRNG/轨迹/干预，hour 为该 stay 入科后小时，
  // time 为历史绝对时间；dischargeTime 非空 => 不占当前床位。
  for (const spec of HISTORICAL_SPECS) {
    const profile = PROFILES[spec.patientIndex];
    const patientId = `p${String(spec.patientIndex + 1).padStart(2, "0")}`;
    const currentAdmit = new Date(ANCHOR_TIME).getTime() - profile.priorDays * 86400_000;
    const admit = currentAdmit - spec.admitDaysBeforeCurrent * 86400_000;
    stays.push({
      id: spec.stayId, patientId, bed: spec.bed,
      archetype: `历史住院：${spec.diagnosis}`,
      admitTime: new Date(admit).toISOString(),
      dischargeTime: new Date(admit + spec.hours * 3600_000).toISOString(),
    });
    emitObservations({
      observations, stayId: spec.stayId, traj: spec.traj, hours: spec.hours,
      rand: mulberry32(20261101 + spec.patientIndex * 104729),
      timeOfHour: (hour) => new Date(admit + hour * 3600_000).toISOString(),
      missing: new Set(),
    });
    spec.interventions.forEach((item, i) => {
      interventions.push({ ...item, id: `${spec.stayId}-iv${i + 1}`, stayId: spec.stayId });
    });
  }

  return { patients, stays, observations, interventions };
}
