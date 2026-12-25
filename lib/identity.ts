/**
 * 患者身份映射：外部系统标识 ↔ 本系统标识。
 * - 内部 id 带原始标识的确定性哈希后缀，特殊字符清洗后不碰撞
 *   （如 "a/b" 与 "a_b" 不会合并成同一患者）；
 * - 同一患者多次 ICU 入科：多条 stay 并存，patientId 相同、stayId 不同，
 *   历史 stay（已出科）不占床、不与当前 stay 冲突；
 * - 同一患者同时多条在科 stay、同一床位两个在科患者、同一住院标识
 *   对应多个患者、同一诊疗号对应多个患者：明确报错，不静默合并。
 * 患者/住院/预警三处映射必须共用 internalPatientId/internalStayId。
 */

export interface ExternalPatientIdentity {
  externalPatientId: string;
  externalStayId?: string | null;
  mrn?: string | null;
  bed: string | null;
  /** 入科时间 ISO；null = 未知 */
  admitTime?: string | null;
  /** 出科时间 ISO；null/缺省 = 当前在科 */
  dischargeTime?: string | null;
}

export interface IdentityMapping extends ExternalPatientIdentity {
  patientId: string;
  stayId: string;
  current: boolean;
}

export class IdentityConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityConflictError";
  }
}

/** FNV-1a 32 位哈希（确定性、与运行环境无关） */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function sanitize(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
  return cleaned || "id";
}

export function internalPatientId(externalPatientId: string): string {
  return `ext-${sanitize(externalPatientId)}-${stableHash(externalPatientId)}`;
}

export function internalStayId(
  externalPatientId: string,
  externalStayId?: string | null,
): string {
  const raw = externalStayId ?? externalPatientId;
  return `stay-${sanitize(raw)}-${stableHash(`${externalPatientId}|${raw}`)}`;
}

export function buildIdentityMappings(
  externals: ExternalPatientIdentity[],
): IdentityMapping[] {
  const byStayKey = new Map<string, ExternalPatientIdentity>();
  const byMrn = new Map<string, string>();
  const currentBedOwner = new Map<string, string>();
  const currentStayOfPatient = new Map<string, string>();

  for (const ext of externals) {
    if (!ext.externalPatientId || !String(ext.externalPatientId).trim()) {
      throw new IdentityConflictError("外部患者标识为空，无法建立身份映射");
    }
    const current = !ext.dischargeTime;
    const stayKey = ext.externalStayId ?? `patient:${ext.externalPatientId}`;
    const prevStay = byStayKey.get(stayKey);
    if (prevStay) {
      if (prevStay.externalPatientId !== ext.externalPatientId) {
        throw new IdentityConflictError(
          `住院标识 ${ext.externalStayId} 对应多个患者，拒绝合并`,
        );
      }
      throw new IdentityConflictError(
        `住院标识 ${ext.externalStayId ?? ext.externalPatientId} 重复出现，拒绝合并`,
      );
    }
    byStayKey.set(stayKey, ext);

    if (ext.mrn) {
      const owner = byMrn.get(ext.mrn);
      if (owner && owner !== ext.externalPatientId) {
        throw new IdentityConflictError(`诊疗号 ${ext.mrn} 对应多个患者，拒绝合并`);
      }
      byMrn.set(ext.mrn, ext.externalPatientId);
    }

    if (current) {
      const prevCurrent = currentStayOfPatient.get(ext.externalPatientId);
      if (prevCurrent) {
        throw new IdentityConflictError(
          `患者 ${ext.externalPatientId} 同时存在多条在科住院记录（${prevCurrent} 与 ${stayKey}），拒绝合并`,
        );
      }
      currentStayOfPatient.set(ext.externalPatientId, stayKey);
      if (ext.bed) {
        const bedOwner = currentBedOwner.get(ext.bed);
        if (bedOwner && bedOwner !== ext.externalPatientId) {
          throw new IdentityConflictError(
            `床位 ${ext.bed} 同时对应两个在科患者，拒绝合并`,
          );
        }
        currentBedOwner.set(ext.bed, ext.externalPatientId);
      }
    }
  }

  return externals.map((ext) => ({
    ...ext,
    current: !ext.dischargeTime,
    patientId: internalPatientId(ext.externalPatientId),
    stayId: internalStayId(ext.externalPatientId, ext.externalStayId),
  }));
}

/**
 * 当前 stay 选择口径：优先在科 stay；无在科时取入科时间最晚的历史 stay
 * （入科时间未知排最后）；同入科时间按 stayId 稳定排序。
 */
export function pickCurrentStay<T extends {
  id: string; admitTime: string | null; dischargeTime?: string | null;
}>(stays: T[]): T | null {
  if (!stays.length) return null;
  const sorted = [...stays].sort((a, b) => {
    const aCurrent = !a.dischargeTime ? 0 : 1;
    const bCurrent = !b.dischargeTime ? 0 : 1;
    if (aCurrent !== bCurrent) return aCurrent - bCurrent;
    const at = a.admitTime ? new Date(a.admitTime).getTime() : -Infinity;
    const bt = b.admitTime ? new Date(b.admitTime).getTime() : -Infinity;
    if (bt !== at) return bt - at;
    return a.id.localeCompare(b.id);
  });
  return sorted[0];
}
