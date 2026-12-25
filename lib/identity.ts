/**
 * 患者身份映射：外部系统标识 ↔ 本系统标识。
 * 外部标识来自 SmartCare patient._id / mrn / hisBed 等（见 docs/REUSE_AUDIT.md）；
 * 本系统内部 id 必须稳定且不直接暴露外部主键拼接规则之外的信息。
 * 冲突（同一床号两个在科 stay、同一 mrn 两个 patientId 等）明确报错，
 * 不静默合并，避免串号。
 */

export interface ExternalPatientIdentity {
  /** 外部患者主键，如 SmartCare patient._id */
  externalPatientId: string;
  /** 外部住院/就诊标识，如 stayId / visitId，可空 */
  externalStayId?: string | null;
  /** 诊疗号 mrn，可空 */
  mrn?: string | null;
  bed: string;
}

export interface IdentityMapping extends ExternalPatientIdentity {
  /** 本系统患者 id */
  patientId: string;
  /** 本系统住院 id */
  stayId: string;
}

export class IdentityConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IdentityConflictError";
  }
}

function sanitize(value: string): string {
  return value.replace(/[^A-Za-z0-9_-]/g, "_");
}

export function buildIdentityMappings(
  externals: ExternalPatientIdentity[],
): IdentityMapping[] {
  const byPatient = new Map<string, ExternalPatientIdentity>();
  const byStay = new Map<string, ExternalPatientIdentity>();
  const byMrn = new Map<string, ExternalPatientIdentity>();
  const byBed = new Map<string, ExternalPatientIdentity>();

  for (const ext of externals) {
    if (!ext.externalPatientId) {
      throw new IdentityConflictError("外部患者标识为空，无法建立身份映射");
    }
    const prevPatient = byPatient.get(ext.externalPatientId);
    if (prevPatient && prevPatient.bed !== ext.bed) {
      throw new IdentityConflictError(
        `患者 ${ext.externalPatientId} 同时出现在床位 ${prevPatient.bed} 与 ${ext.bed}，拒绝合并`,
      );
    }
    if (ext.externalStayId) {
      const prevStay = byStay.get(ext.externalStayId);
      if (prevStay && prevStay.externalPatientId !== ext.externalPatientId) {
        throw new IdentityConflictError(
          `住院标识 ${ext.externalStayId} 对应多个患者，拒绝合并`,
        );
      }
      byStay.set(ext.externalStayId, ext);
    }
    if (ext.mrn) {
      const prevMrn = byMrn.get(ext.mrn);
      if (prevMrn && prevMrn.externalPatientId !== ext.externalPatientId) {
        throw new IdentityConflictError(`诊疗号 ${ext.mrn} 对应多个患者，拒绝合并`);
      }
      byMrn.set(ext.mrn, ext);
    }
    const prevBed = byBed.get(ext.bed);
    if (prevBed && prevBed.externalPatientId !== ext.externalPatientId) {
      throw new IdentityConflictError(
        `床位 ${ext.bed} 同时对应两个在科患者，拒绝合并`,
      );
    }
    byPatient.set(ext.externalPatientId, ext);
    byBed.set(ext.bed, ext);
  }

  return externals.map((ext) => ({
    ...ext,
    patientId: `ext-${sanitize(ext.externalPatientId)}`,
    stayId: `stay-${sanitize(ext.externalStayId ?? ext.externalPatientId)}`,
  }));
}
