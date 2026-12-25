/**
 * MIMIC-IV Demo CSV 导入脚本骨架。
 *
 * 用法：npm run import:mimic -- <csv目录> [输出json]
 * 例：  npm run import:mimic -- scripts/sample-mimic data/imported.json
 *
 * 期望目录内文件（MIMIC-IV Demo 的 hosp/ 与 icu/ 模块，文件名可带 .csv.gz 请先解压）：
 *   patients.csv    subject_id, gender, anchor_age, ...
 *   icustays.csv    subject_id, hadm_id, stay_id, intime, outtime, first_careunit, ...
 *   chartevents.csv subject_id, hadm_id, stay_id, charttime, itemid, valuenum, valueuom
 *   labevents.csv   subject_id, hadm_id, charttime, itemid, valuenum, valueuom
 *
 * 输出与 lib/seed.ts SeedData 同构的 JSON；接 PostgreSQL 时改为逐表 upsert 即可。
 * 注意：MIMIC 数据有使用协议，导入真实数据前先确认授权；本脚本不内置任何真实数据。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** MIMIC-IV itemid → 本项目指标代码（常用映射，使用前按 d_items/d_labitems 复核） */
export const CHARTEVENT_ITEMIDS: Record<string, string> = {
  "220045": "hr", // Heart Rate
  "220179": "sbp", // Non Invasive Blood Pressure systolic
  "220180": "dbp", // Non Invasive Blood Pressure diastolic
  "220181": "map", // Non Invasive Blood Pressure mean
  "220210": "rr", // Respiratory Rate
  "220277": "spo2", // O2 saturation pulseoxymetry
  "223761": "temp", // Temperature Fahrenheit（需换算，见下方）
  "223762": "temp", // Temperature Celsius
  "223901": "gcs", // GCS - Verbal（演示简化：实际应合并 Eye+Verbal+Motor）
  "226559": "urine", // Foley 尿量（逐次记录，需按小时聚合）
  "223835": "fio2", // Inspired O2 Fraction
};

export const LABEVENT_ITEMIDS: Record<string, string> = {
  "50813": "lactate", // Lactate
  "50912": "creatinine", // Creatinine
  "50885": "bilirubin", // Bilirubin, Total
  "51265": "platelets", // Platelet Count
  "50821": "pao2", // pO2（与 FiO2 配对算 pfRatio，此处仅透传标记）
};

const UNITS: Record<string, string> = {
  hr: "bpm", sbp: "mmHg", dbp: "mmHg", map: "mmHg", rr: "/min", spo2: "%",
  temp: "℃", gcs: "分", lactate: "mmol/L", creatinine: "mg/dL",
  bilirubin: "mg/dL", platelets: "×10⁹/L", urine: "mL/h", fio2: "%",
};

function parseCsv(text: string): Record<string, string>[] {
  const lines = text.trim().split(/\r?\n/);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).filter(Boolean).map((line) => {
    // 演示级解析：不处理引号内逗号，真实导入建议换 csv-parse
    const cells = line.split(",");
    return Object.fromEntries(headers.map((h, i) => [h, (cells[i] ?? "").trim()]));
  });
}

function readCsv(dir: string, name: string): Record<string, string>[] {
  const file = path.join(dir, name);
  if (!existsSync(file)) {
    console.warn(`跳过缺失文件：${name}`);
    return [];
  }
  return parseCsv(readFileSync(file, "utf8"));
}

function main() {
  const dir = process.argv[2];
  const out = process.argv[3] ?? "data/imported.json";
  if (!dir) {
    console.error("用法：npm run import:mimic -- <csv目录> [输出json]");
    process.exit(1);
  }

  const patientRows = readCsv(dir, "patients.csv");
  const stayRows = readCsv(dir, "icustays.csv");
  const chartRows = readCsv(dir, "chartevents.csv");
  const labRows = readCsv(dir, "labevents.csv");

  const patients = patientRows.map((row) => ({
    id: `mimic-${row.subject_id}`,
    name: `患者 ${row.subject_id}`, // MIMIC 去标识，无姓名
    age: Number(row.anchor_age ?? 0),
    sex: row.gender === "F" ? "女" : "男",
    diagnosis: "（待接 diagnoses_icd 映射）",
  }));

  const stays = stayRows.map((row, i) => ({
    id: `mimic-stay-${row.stay_id}`,
    patientId: `mimic-${row.subject_id}`,
    bed: `ICU-${String(i + 1).padStart(2, "0")}`,
    admitTime: new Date(row.intime.replace(" ", "T")).toISOString(),
    archetype: "mimic",
    _intime: new Date(row.intime.replace(" ", "T")).getTime(),
    _hadmId: row.hadm_id,
  }));
  const stayById = new Map(stays.map((s) => [s.id.replace("mimic-stay-", ""), s]));
  const stayByHadm = new Map(stays.map((s) => [s._hadmId, s]));

  const observations: unknown[] = [];
  const pushObs = (
    stay: (typeof stays)[number] | undefined,
    code: string, charttime: string, rawValue: string, itemid: string,
  ) => {
    if (!stay || code === "pao2") return; // pfRatio 需 PaO2 与 FiO2 时间配对，见 README
    let value = Number(rawValue);
    if (!Number.isFinite(value)) return;
    if (itemid === "223761") value = ((value - 32) * 5) / 9; // 华氏转摄氏
    const time = new Date(charttime.replace(" ", "T"));
    const hour = Math.floor((time.getTime() - stay._intime) / 3600_000);
    if (hour < 0 || hour >= 48) return; // 演示窗：入科后 48 小时
    observations.push({
      stayId: stay.id, code, hour, time: time.toISOString(),
      value: Number(value.toFixed(2)), unit: UNITS[code] ?? "", source: "mimic",
    });
  };

  for (const row of chartRows) {
    const code = CHARTEVENT_ITEMIDS[row.itemid];
    if (code) pushObs(stayById.get(row.stay_id), code, row.charttime, row.valuenum, row.itemid);
  }
  for (const row of labRows) {
    const code = LABEVENT_ITEMIDS[row.itemid];
    if (code) pushObs(stayByHadm.get(row.hadm_id), code, row.charttime, row.valuenum, row.itemid);
  }

  const result = {
    patients,
    stays: stays.map(({ _intime, _hadmId, ...stay }) => stay),
    observations,
    interventions: [], // 抗生素/培养/升压药需接 prescriptions、microbiologyevents、inputevents，见 README
  };

  mkdirSync(path.dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(result, null, 2));
  console.log(
    `导入完成：患者 ${patients.length}，ICU 住院 ${stays.length}，观测 ${observations.length} → ${out}`,
  );
}

main();
