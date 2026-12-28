/**
 * 预警处置持久化（未配置 MongoDB 时的演示本地文件存储）。
 * - 路径：ALERT_STORE_PATH 环境变量，默认 data/alerts.json；
 * - 原子写：写临时文件后 rename，避免写一半损坏；
 * - 保存处置状态与审计记录（谁/何时/从何状态到何状态），重启恢复；
 * - 文件损坏时明确抛错，不静默丢弃处置记录。
 * 配置 MONGODB_URI 时不走本文件（见 lib/mongo-repository.ts）；
 * 真实模式处置经适配器回写后端为权威，Mongo 只存审计镜像。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { Alert, AlertHistoryEntry, AlertStatus } from "./types";

export interface AlertAuditEntry {
  alertId: string;
  actor: string;
  at: string;
  fromStatus: AlertStatus;
  toStatus: AlertStatus;
}

interface StoredAlertState {
  status: AlertStatus;
  handledBy: string | null;
  handledAt: string | null;
  history: AlertHistoryEntry[];
}

interface StoreFile {
  version: 1;
  alerts: Record<string, StoredAlertState>;
  audit: AlertAuditEntry[];
}

export function alertStorePath(): string {
  return resolve(process.env.ALERT_STORE_PATH ?? "data/alerts.json");
}

function load(path: string): StoreFile {
  if (!existsSync(path)) return { version: 1, alerts: {}, audit: [] };
  const raw = readFileSync(path, "utf8");
  let parsed: StoreFile;
  try {
    parsed = JSON.parse(raw) as StoreFile;
  } catch {
    throw new Error(`预警存储文件损坏（非合法 JSON）：${path}，拒绝静默重置处置记录`);
  }
  if (parsed.version !== 1 || typeof parsed.alerts !== "object" || !Array.isArray(parsed.audit)) {
    throw new Error(`预警存储文件格式不支持：${path}`);
  }
  return parsed;
}

function save(path: string, data: StoreFile): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  renameSync(tmp, path);
}

/** 把持久化处置状态叠加到规则生成的预警上 */
export function applyPersistedAlertState(alerts: Alert[], path = alertStorePath()): Alert[] {
  const store = load(path);
  for (const alert of alerts) {
    const saved = store.alerts[alert.id];
    if (!saved) continue;
    alert.status = saved.status;
    alert.handledBy = saved.handledBy;
    alert.handledAt = saved.handledAt;
    const statusHistory = saved.history.filter((h) => h.kind === "status");
    alert.history = [...(alert.history ?? []), ...statusHistory]
      .sort((a, b) => a.time.localeCompare(b.time));
  }
  return alerts;
}

/** 处置落盘 + 审计；返回审计条目 */
export function persistAlertStatus(
  alert: Alert, status: AlertStatus, actor: string, path = alertStorePath(),
  reason?: string,
): AlertAuditEntry {
  const store = load(path);
  const fromStatus = alert.status;
  // 幂等：重复提交同一状态（双标签/重试）不重复追加历史与审计
  const existing = store.alerts[alert.id];
  if (existing && existing.status === status && fromStatus === status) {
    return {
      alertId: alert.id, actor: existing.handledBy ?? actor,
      at: existing.handledAt ?? new Date().toISOString(),
      fromStatus, toStatus: status,
    };
  }
  const at = new Date().toISOString();
  const entry: AlertAuditEntry = { alertId: alert.id, actor, at, fromStatus, toStatus: status };
  const prev = store.alerts[alert.id];
  const historyEntry: AlertHistoryEntry = {
    hour: alert.hour, time: at, kind: "status",
    level: alert.level, reason: reason?.trim() || `处置状态 ${fromStatus} → ${status}`,
    fromStatus, toStatus: status, actor,
  };
  store.alerts[alert.id] = {
    status,
    handledBy: status === "pending" ? null : actor,
    handledAt: status === "pending" ? null : at,
    history: [...(prev?.history ?? []), historyEntry],
  };
  store.audit.push(entry);
  save(path, store);

  alert.status = status;
  alert.handledBy = store.alerts[alert.id].handledBy;
  alert.handledAt = store.alerts[alert.id].handledAt;
  alert.history = [...(alert.history ?? []), historyEntry];
  return entry;
}

export function readAlertAudit(path = alertStorePath()): AlertAuditEntry[] {
  return load(path).audit;
}
