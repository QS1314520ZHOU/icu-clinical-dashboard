/**
 * MongoDB 连通性检查：npm run db:check
 * 未配置 MONGODB_URI 时明确提示并以退出码 2 结束；连接失败退出码 1。
 * 输出不包含连接串与密码。
 */
import {
  MongoConfigError, closeMongoClient, databaseStatus, mongoConfigured,
} from "../lib/mongo";

async function main() {
  if (!mongoConfigured()) {
    console.error("MongoDB 未配置：请设置 MONGODB_URI 后再运行 db:check（未做连通性验证）");
    process.exit(2);
  }
  try {
    const status = await databaseStatus();
    if (!status.connected) {
      console.error(`MongoDB 不可用：${status.detail}`);
      process.exit(1);
    }
    console.log(`MongoDB 已连接：数据库 ${status.database}，持久化方式 ${status.persistence}`);
  } catch (error) {
    console.error(error instanceof MongoConfigError ? error.message : "MongoDB 检查失败");
    process.exit(1);
  } finally {
    await closeMongoClient();
  }
}

void main();
