import { describe, expect, it } from "vitest";
import {
  MongoConfigError, databaseConfigStatus, resolveMongoConfig,
} from "@/lib/mongo";
import {
  MONGO_COLLECTIONS, MONGO_INDEXES, ensureMongoIndexes,
} from "@/lib/mongo-schema";
import {
  MongoConcurrencyError, findIdentityMapping, listScoreSnapshots,
  saveIdentityMappings, saveScoreSnapshot, syncGeneratedAlerts,
  updateAlertStatusInMongo, upsertClinicalDataset,
  type MongoCollectionLike, type MongoDbLike,
} from "@/lib/mongo-repository";
import type { Alert } from "@/lib/types";

/** 注入式 fake collection：只实现仓储用到的操作，不依赖真实 Mongo 服务。 */
class FakeCollection<T extends { _id: string }> implements MongoCollectionLike<T> {
  docs = new Map<string, T>();
  indexes: { keys: Record<string, 1 | -1>; name?: string }[] = [];

  private matches(doc: T, filter: Record<string, unknown>): boolean {
    return Object.entries(filter).every(
      ([key, value]) => (doc as Record<string, unknown>)[key] === value,
    );
  }

  async findOne(filter: Record<string, unknown>): Promise<T | null> {
    return [...this.docs.values()].find((doc) => this.matches(doc, filter)) ?? null;
  }

  async updateOne(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    options?: { upsert?: boolean },
  ) {
    const existing = await this.findOne(filter);
    if (!existing) {
      if (!options?.upsert) return { matchedCount: 0, modifiedCount: 0 };
      const doc = {
        ...(filter._id ? { _id: filter._id } : {}),
        ...((update.$setOnInsert as object) ?? {}),
        ...((update.$set as object) ?? {}),
      } as T;
      this.docs.set(doc._id, doc);
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    const next = { ...existing } as Record<string, unknown>;
    Object.assign(next, (update.$set as object) ?? {});
    for (const [key, value] of Object.entries((update.$inc as Record<string, number>) ?? {})) {
      next[key] = Number(next[key] ?? 0) + value;
    }
    for (const [key, value] of Object.entries((update.$push as Record<string, unknown>) ?? {})) {
      next[key] = [...((next[key] as unknown[]) ?? []), value];
    }
    this.docs.set(existing._id, next as T);
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async insertOne(doc: T) {
    if (this.docs.has(doc._id)) throw new Error("duplicate key");
    this.docs.set(doc._id, doc);
    return { insertedId: doc._id };
  }

  find(filter: Record<string, unknown> = {}) {
    let rows = [...this.docs.values()].filter((doc) => this.matches(doc, filter));
    const cursor = {
      sort(spec: Record<string, 1 | -1>) {
        const [key, direction] = Object.entries(spec)[0];
        rows = rows.sort((a, b) => String(
          (a as Record<string, unknown>)[key],
        ).localeCompare(String((b as Record<string, unknown>)[key])) * direction);
        return cursor;
      },
      async toArray() { return rows; },
    };
    return cursor;
  }

  async bulkWrite(operations: unknown[]) {
    for (const operation of operations as {
      updateOne: {
        filter: Record<string, unknown>;
        update: Record<string, unknown>;
        upsert?: boolean;
      };
    }[]) {
      const { filter, update, upsert } = operation.updateOne;
      await this.updateOne(filter, update, { upsert });
    }
    return { ok: 1 };
  }

  async createIndex(keys: Record<string, 1 | -1>, options?: { name?: string }) {
    this.indexes.push({ keys, name: options?.name });
    return options?.name ?? Object.keys(keys).join("_");
  }
}

class FakeDb implements MongoDbLike {
  collections = new Map<string, FakeCollection<{ _id: string }>>();
  collection<T extends { _id: string } = { _id: string }>(name: string) {
    if (!this.collections.has(name)) {
      this.collections.set(name, new FakeCollection());
    }
    return this.collections.get(name) as unknown as MongoCollectionLike<T>;
  }
}

function sampleAlert(overrides: Partial<Alert> = {}): Alert {
  return {
    id: "alert-s01-sepsis",
    stayId: "s01",
    patientId: "p01",
    bed: "ICU-01",
    patientName: "样例患者",
    type: "sepsis",
    level: "warn",
    title: "脓毒症预警",
    hour: 10,
    time: "2026-01-01T10:00:00.000Z",
    status: "pending",
    handledBy: null,
    handledAt: null,
    evidence: {
      reason: "样例证据", baselineSofa: 2, currentSofa: 5, sofaDelta: 3,
      suspectedInfectionHour: 8, lactate: 2.5, map: 68, urine: 25,
      qsofa: 2, window: "24h", missing: [],
    },
    history: [{
      hour: 10, time: "2026-01-01T10:00:00.000Z", kind: "triggered",
      level: "warn", reason: "触发",
    }],
    ...overrides,
  };
}

describe("MongoDB 配置与隔离", () => {
  it("未配置返回 null，状态标明本地文件且不含连接串", () => {
    expect(resolveMongoConfig({ DATA_MODE: "demo" })).toBeNull();
    const status = databaseConfigStatus({ DATA_MODE: "demo" });
    expect(status).toMatchObject({
      type: "mongodb", configured: false, persistence: "local-file",
      label: "本地文件",
    });
    expect(JSON.stringify(status)).not.toContain("mongodb://");
  });

  it("demo/real 默认分库，MONGODB_DB 只覆盖当前模式", () => {
    const demo = resolveMongoConfig({
      DATA_MODE: "demo", MONGODB_URI: "mongodb://localhost:27017",
    })!;
    expect(demo.database).toBe("icu_dashboard_demo");
    expect(demo.realDatabase).toBe("icu_dashboard");

    const real = resolveMongoConfig({
      DATA_MODE: "real",
      MONGODB_URI: "mongodb://localhost:27017",
      MONGODB_DB: "icu_dashboard_prod",
    })!;
    expect(real.database).toBe("icu_dashboard_prod");
    expect(real.demoDatabase).toBe("icu_dashboard_demo");
  });

  it("demo/real 指向同一库时报配置错误", () => {
    expect(() => resolveMongoConfig({
      DATA_MODE: "demo",
      MONGODB_URI: "mongodb://localhost:27017",
      MONGODB_DB: "icu_dashboard",
    })).toThrow(MongoConfigError);
    expect(() => resolveMongoConfig({
      DATA_MODE: "real",
      MONGODB_URI: "mongodb://localhost:27017",
      MONGODB_DEMO_DB: "same_db",
      MONGODB_REAL_DB: "same_db",
    })).toThrow(/不得相同/);
  });

  it("非法连接串错误不回显内容", () => {
    expect(() => resolveMongoConfig({
      DATA_MODE: "demo", MONGODB_URI: "not-a-uri-with-secret",
    })).toThrow(MongoConfigError);
    try {
      resolveMongoConfig({ DATA_MODE: "demo", MONGODB_URI: "not-a-uri-with-secret" });
    } catch (error) {
      expect((error as Error).message).not.toContain("secret");
    }
  });
});

describe("MongoDB 集合与索引定义", () => {
  it("八个集合齐全，身份映射唯一键已定义", () => {
    expect(Object.values(MONGO_COLLECTIONS)).toEqual([
      "patients", "icu_stays", "observations", "interventions",
      "scores", "alerts", "alert_audit", "identity_mappings",
    ]);
    const unique = MONGO_INDEXES.filter((index) => index.options?.unique);
    expect(unique.map((index) => index.options?.name)).toEqual(expect.arrayContaining([
      "identity_external_patient_unique",
      "identity_stay_unique",
      "identity_external_stay_unique",
    ]));
  });

  it("ensureMongoIndexes 按集中定义逐个建索引", async () => {
    const db = new FakeDb();
    const created = await ensureMongoIndexes(db as never);
    expect(created).toHaveLength(MONGO_INDEXES.length);
    expect(db.collections.get("alerts")?.indexes.length).toBeGreaterThan(0);
  });
});

describe("MongoDB 预警仓储", () => {
  it("生成同步保留已处置状态，升级字段更新", async () => {
    const db = new FakeDb();
    const [first] = await syncGeneratedAlerts(db, [sampleAlert()], "demo");
    expect(first.version).toBe(1);

    const { alert: handled, audit } = await updateAlertStatusInMongo(
      db, first, "acknowledged", "样例医生",
    );
    expect(handled.status).toBe("acknowledged");
    expect(handled.version).toBe(2);
    expect(audit).toMatchObject({
      alertId: first.id, fromStatus: "pending", toStatus: "acknowledged",
      origin: "demo",
    });
    expect(db.collections.get("alert_audit")?.docs.size).toBe(1);

    const [resynced] = await syncGeneratedAlerts(
      db, [sampleAlert({ level: "high" })], "demo",
    );
    expect(resynced.level).toBe("high");
    expect(resynced.status).toBe("acknowledged");
    expect(resynced.handledBy).toBe("样例医生");
  });

  it("版本冲突时条件更新拒绝覆盖", async () => {
    const db = new FakeDb();
    const [alert] = await syncGeneratedAlerts(db, [sampleAlert()], "demo");
    await updateAlertStatusInMongo(db, alert, "acknowledged", "甲");
    // 模拟并发竞态：仓储读到版本后、条件更新前，另一操作先递增了版本。
    const collection = db.collections.get("alerts")!;
    const originalUpdate = collection.updateOne.bind(collection);
    let raced = false;
    collection.updateOne = async (filter, update, options) => {
      if (!raced) {
        raced = true;
        const stored = collection.docs.get(alert.id) as unknown as { version: number };
        stored.version += 1;
      }
      return originalUpdate(filter, update, options);
    };
    await expect(syncGeneratedAlerts(db, [alert], "demo"))
      .rejects.toThrow(MongoConcurrencyError);
  });
});

describe("MongoDB 身份映射、评分快照与数据集", () => {
  it("身份映射可保存并读回", async () => {
    const db = new FakeDb();
    await saveIdentityMappings(db, [{
      externalPatientId: "ext-1", externalStayId: "ext-s1", mrn: "M1",
      bed: "ICU-01", patientId: "ext-ext-1", stayId: "stay-ext-s1", current: true,
    }], "real");
    expect(await findIdentityMapping(db, "ext-ext-1")).toMatchObject({
      externalPatientId: "ext-1", bed: "ICU-01",
    });
  });

  it("评分快照 upsert 后可按 stay 查询", async () => {
    const db = new FakeDb();
    await saveScoreSnapshot(db, {
      stayId: "s01", patientId: "p01", type: "sofa", total: 8,
      complete: false, subScores: [], window: "24h",
      computedAt: "2026-01-01T10:00:00.000Z",
    }, "demo");
    const rows = await listScoreSnapshots(db, "s01", "sofa");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ total: 8, complete: false, sourceMode: "demo" });
  });

  it("数据集 upsert 使用确定性 _id 且重复写入不增行", async () => {
    const db = new FakeDb();
    const dataset = {
      patients: [{
        id: "p01", name: "样例", age: 60, sex: "男" as const, diagnosis: "肺炎",
      }],
      stays: [{
        id: "s01", patientId: "p01", bed: "ICU-01",
        admitTime: "2026-01-01T08:00:00.000Z", archetype: "demo",
      }],
      observations: [{
        stayId: "s01", code: "hr" as const, hour: 1,
        time: "2026-01-01T09:00:00.000Z", value: 110, unit: "bpm",
        source: "seed" as const,
      }],
      interventions: [],
    };
    await upsertClinicalDataset(db, dataset, "demo");
    await upsertClinicalDataset(db, dataset, "demo");
    expect(db.collections.get("patients")?.docs.size).toBe(1);
    expect(db.collections.get("observations")?.docs.size).toBe(1);
    expect([...db.collections.get("observations")!.docs.keys()][0])
      .toBe("s01:hr:2026-01-01T09:00:00.000Z:seed");
  });
});
