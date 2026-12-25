/**
 * MongoDB 连接管理（官方 mongodb Node driver）。
 *
 * 配置：
 * - MONGODB_URI：必填才启用；未配置时演示预警保留本地文件，真实模式无审计镜像。
 * - MONGODB_DB：可选，覆盖当前 DATA_MODE 的默认库名。
 * - MONGODB_DEMO_DB / MONGODB_REAL_DB：可选，分别覆盖两模式库名（便于校验隔离）。
 * - MONGODB_TIMEOUT_MS：可选，连接/选主超时，默认 5000。
 *
 * 隔离口径：demo 默认 icu_dashboard_demo，real 默认 icu_dashboard；
 * 两模式解析出的库名相同直接报配置错误。连接串与密码永不进入日志、
 * API 响应与错误信息；配置了但连不上时明确抛错，禁止静默降级到文件/内存。
 */
import { MongoClient, type Db } from "mongodb";
import { dataMode, type DatabaseStatus } from "./datasource";
import type { MongoSourceMode } from "./mongo-schema";

export const DEFAULT_DEMO_DB = "icu_dashboard_demo";
export const DEFAULT_REAL_DB = "icu_dashboard";

export interface MongoConfig {
  mode: MongoSourceMode;
  uri: string;
  database: string;
  demoDatabase: string;
  realDatabase: string;
  timeoutMs: number;
}

export class MongoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MongoConfigError";
  }
}

export class MongoNotConfiguredError extends Error {
  constructor() {
    super("未配置 MONGODB_URI，MongoDB 未启用");
    this.name = "MongoNotConfiguredError";
  }
}

export class MongoUnavailableError extends Error {
  database: string;
  constructor(database: string, detail = "MongoDB 连接失败") {
    super(`${detail}（数据库 ${database}），不降级到本地文件或内存`);
    this.name = "MongoUnavailableError";
    this.database = database;
  }
}

type Env = Record<string, string | undefined>;

function clean(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function validateDatabaseName(name: string, envName: string): string {
  if (name.length > 63 || /[/\\."$*<>:|?\s]/.test(name)) {
    throw new MongoConfigError(`${envName} 不是合法 MongoDB 数据库名`);
  }
  return name;
}

export function resolveMongoConfig(env: Env = process.env): MongoConfig | null {
  const uri = clean(env.MONGODB_URI);
  if (!uri) return null;

  const mode = dataModeFromEnv(env);
  if (mode === "invalid") {
    throw new MongoConfigError("DATA_MODE 只能是 demo 或 real，无法确定 MongoDB 数据库");
  }
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new MongoConfigError("MONGODB_URI 格式不合法（不回显连接串）");
  }
  if (parsed.protocol !== "mongodb:" && parsed.protocol !== "mongodb+srv:") {
    throw new MongoConfigError("MONGODB_URI 必须以 mongodb:// 或 mongodb+srv:// 开头");
  }

  const override = clean(env.MONGODB_DB);
  const demoDatabase = validateDatabaseName(
    clean(env.MONGODB_DEMO_DB)
      ?? (mode === "demo" ? override : null)
      ?? DEFAULT_DEMO_DB,
    "MONGODB_DEMO_DB/MONGODB_DB",
  );
  const realDatabase = validateDatabaseName(
    clean(env.MONGODB_REAL_DB)
      ?? (mode === "real" ? override : null)
      ?? DEFAULT_REAL_DB,
    "MONGODB_REAL_DB/MONGODB_DB",
  );
  if (demoDatabase === realDatabase) {
    throw new MongoConfigError(
      `演示与真实 MongoDB 数据库不得相同（均为 ${demoDatabase}），拒绝混用`,
    );
  }

  const rawTimeout = clean(env.MONGODB_TIMEOUT_MS);
  const timeoutMs = rawTimeout === null ? 5000 : Number(rawTimeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new MongoConfigError("MONGODB_TIMEOUT_MS 必须是 100–60000 的整数");
  }

  return {
    mode,
    uri,
    database: mode === "demo" ? demoDatabase : realDatabase,
    demoDatabase,
    realDatabase,
    timeoutMs,
  };
}

function dataModeFromEnv(env: Env): MongoSourceMode | "invalid" {
  if (env === process.env) {
    const mode = dataMode();
    return mode;
  }
  const raw = (env.DATA_MODE ?? "demo").trim().toLowerCase();
  return raw === "demo" || raw === "real" ? raw : "invalid";
}

export function mongoConfigured(env: Env = process.env): boolean {
  return clean(env.MONGODB_URI) !== null;
}

interface MongoClientLike {
  connect(): Promise<unknown>;
  db(name: string): Db;
  close(): Promise<void>;
}

type MongoClientFactory = (config: MongoConfig) => MongoClientLike;

const defaultFactory: MongoClientFactory = (config) => new MongoClient(config.uri, {
  serverSelectionTimeoutMS: config.timeoutMs,
  connectTimeoutMS: config.timeoutMs,
  maxPoolSize: 10,
  appName: "icu-clinical-dashboard",
});

let clientFactory: MongoClientFactory = defaultFactory;

declare global {
  // eslint-disable-next-line no-var
  var __icuMongo: {
    key: string;
    client: MongoClientLike;
    dbPromise: Promise<Db>;
  } | undefined;
}

/** 仅供单元测试注入 fake client；生产代码不得调用。 */
export function __setMongoClientFactoryForTests(factory: MongoClientFactory | null): void {
  clientFactory = factory ?? defaultFactory;
  globalThis.__icuMongo = undefined;
}

export async function getMongoDb(env: Env = process.env): Promise<Db> {
  const config = resolveMongoConfig(env);
  if (!config) throw new MongoNotConfiguredError();

  const key = `${config.mode}:${config.database}:${config.timeoutMs}:${config.uri}`;
  const existing = globalThis.__icuMongo;
  if (existing && existing.key === key) return existing.dbPromise;
  if (existing) {
    globalThis.__icuMongo = undefined;
    await existing.client.close().catch(() => undefined);
  }

  const client = clientFactory(config);
  const dbPromise = (async () => {
    try {
      await client.connect();
      const db = client.db(config.database);
      await db.command({ ping: 1 });
      return db;
    } catch {
      // 不透传 driver 错误详情，避免连接串/主机信息进入日志与 API。
      throw new MongoUnavailableError(config.database);
    }
  })();
  globalThis.__icuMongo = { key, client, dbPromise };
  try {
    return await dbPromise;
  } catch (error) {
    if (globalThis.__icuMongo?.key === key) globalThis.__icuMongo = undefined;
    await client.close().catch(() => undefined);
    throw error;
  }
}

export async function closeMongoClient(): Promise<void> {
  const existing = globalThis.__icuMongo;
  globalThis.__icuMongo = undefined;
  if (existing) await existing.client.close().catch(() => undefined);
}

function persistenceFor(mode: MongoSourceMode | "invalid", configured: boolean):
DatabaseStatus["persistence"] {
  if (configured) return "mongodb";
  return mode === "demo" ? "local-file" : "unconfigured";
}

/** 同步状态（不探测连接），供顶栏使用；不泄露连接串。 */
export function databaseConfigStatus(env: Env = process.env): DatabaseStatus {
  const checkedAt = new Date().toISOString();
  const mode = dataModeFromEnv(env);
  if (!mongoConfigured(env)) {
    const persistence = persistenceFor(mode, false);
    return {
      type: "mongodb",
      configured: false,
      connected: null,
      database: null,
      persistence,
      label: persistence === "local-file" ? "本地文件" : "MongoDB 未配置",
      detail: persistence === "local-file"
        ? "未配置 MONGODB_URI，演示预警处置存本地文件"
        : "未配置 MONGODB_URI，真实模式无本系统审计镜像",
      checkedAt,
    };
  }
  try {
    const config = resolveMongoConfig(env)!;
    return {
      type: "mongodb",
      configured: true,
      connected: null,
      database: config.database,
      persistence: "mongodb",
      label: `MongoDB · ${config.database}`,
      detail: "已配置 MongoDB（连接状态见 /api/datasource）",
      checkedAt,
    };
  } catch (error) {
    return {
      type: "mongodb",
      configured: true,
      connected: false,
      database: null,
      persistence: "mongodb",
      label: "MongoDB 配置错误",
      detail: error instanceof Error ? error.message : "MongoDB 配置错误",
      checkedAt,
    };
  }
}

/** 实际 ping 后的状态，供 /api/datasource 使用。 */
export async function databaseStatus(env: Env = process.env): Promise<DatabaseStatus> {
  const base = databaseConfigStatus(env);
  if (!base.configured) return base;
  if (base.label === "MongoDB 配置错误") return base;
  try {
    await getMongoDb(env);
    return {
      ...base,
      connected: true,
      label: `MongoDB · ${base.database}`,
      detail: "MongoDB 已连接",
      checkedAt: new Date().toISOString(),
    };
  } catch (error) {
    return {
      ...base,
      connected: false,
      label: "MongoDB 不可用",
      detail: error instanceof Error ? error.message : "MongoDB 连接失败，不降级",
      checkedAt: new Date().toISOString(),
    };
  }
}
