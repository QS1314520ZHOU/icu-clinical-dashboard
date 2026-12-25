/**
 * 显式把模拟种子写入演示 MongoDB：npm run db:seed-demo -- --confirm-demo
 *
 * 安全口径：必须同时满足 DATA_MODE=demo、已配置 MONGODB_URI、带
 * --confirm-demo；目标只能是演示库，禁止写 real 库。默认启动不自动写库。
 */
import { ClinicalEngine } from "../lib/clinical-engine";
import { closeMongoClient, getMongoDb, mongoConfigured, resolveMongoConfig } from "../lib/mongo";
import { ensureMongoIndexes } from "../lib/mongo-schema";
import { syncGeneratedAlerts, upsertClinicalDataset } from "../lib/mongo-repository";
import { TOTAL_BEDS, generateSeed } from "../lib/seed";

async function main() {
  if (process.env.DATA_MODE !== "demo") {
    console.error("拒绝执行：db:seed-demo 要求显式设置 DATA_MODE=demo");
    process.exit(2);
  }
  if (!process.argv.includes("--confirm-demo")) {
    console.error("拒绝执行：请带 --confirm-demo 确认写入演示库");
    process.exit(2);
  }
  if (!mongoConfigured()) {
    console.error("MongoDB 未配置：请设置 MONGODB_URI（未写入任何数据）");
    process.exit(2);
  }
  try {
    const config = resolveMongoConfig()!;
    if (config.mode !== "demo" || config.database === config.realDatabase) {
      console.error("拒绝执行：目标不是与真实库隔离的演示库");
      process.exit(2);
    }
    const seed = generateSeed();
    const db = await getMongoDb();
    await ensureMongoIndexes(db);
    const counts = await upsertClinicalDataset(db, seed, "demo");
    const engine = new ClinicalEngine({
      patients: seed.patients,
      stays: seed.stays,
      observations: seed.observations,
      interventions: seed.interventions,
      totalBeds: TOTAL_BEDS,
      anchorTime: "2026-12-23T08:00:00+08:00",
      vasoKnown: true,
      ventilationKnown: true,
    });
    const alerts = await syncGeneratedAlerts(db, engine.buildAlerts(47), "demo");
    console.log(
      `演示种子已写入 MongoDB 数据库 ${config.database}：`
      + `患者 ${counts.patients}、住院 ${counts.icu_stays}、观测 ${counts.observations}、`
      + `干预 ${counts.interventions}、预警 ${alerts.length}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : "演示种子写入失败");
    process.exit(1);
  } finally {
    await closeMongoClient();
  }
}

void main();
