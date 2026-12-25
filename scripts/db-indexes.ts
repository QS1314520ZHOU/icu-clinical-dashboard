/**
 * 按 lib/mongo-schema.ts 的集中定义建索引：npm run db:indexes
 * 未配置 MONGODB_URI 时明确提示并以退出码 2 结束。
 */
import { closeMongoClient, getMongoDb, mongoConfigured, resolveMongoConfig } from "../lib/mongo";
import { ensureMongoIndexes } from "../lib/mongo-schema";

async function main() {
  if (!mongoConfigured()) {
    console.error("MongoDB 未配置：请设置 MONGODB_URI 后再运行 db:indexes（未建任何索引）");
    process.exit(2);
  }
  try {
    const config = resolveMongoConfig()!;
    const db = await getMongoDb();
    const created = await ensureMongoIndexes(db);
    console.log(`已在数据库 ${config.database} 确认 ${created.length} 个索引：`);
    for (const item of created) console.log(`- ${item.collection}.${item.name}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "建索引失败");
    process.exit(1);
  } finally {
    await closeMongoClient();
  }
}

void main();
