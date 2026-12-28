"use client";

/**
 * 统一空状态/错误态：无数据、缺失不可评估、未开通未接入、接口失败、
 * 不存在、加载中六态分开说，文案中文人话（见 lib/empty-state.ts）。
 * 颜色纪律：红只留患者危急，接口失败/缺失用橙，纯无数据用中性灰；
 * 无渐变、无大圆角、无胶囊。失败态必须给重试入口（onRetry）。
 */
import Link from "next/link";
import type { ReactNode } from "react";
import type { EmptyKind } from "@/lib/empty-state";

export type { EmptyKind };

const KIND_STYLE: Record<EmptyKind, { bar: string; title: string }> = {
  empty: { bar: "#c3cedd", title: "text-host-text" },
  missing: { bar: "#d97706", title: "text-[#92580a]" },
  unavailable: { bar: "#d97706", title: "text-[#92580a]" },
  error: { bar: "#d97706", title: "text-[#92580a]" },
  "not-found": { bar: "#c3cedd", title: "text-host-text" },
  loading: { bar: "#1e6fd9", title: "text-host-muted" },
};

export interface EmptyStateProps {
  kind: EmptyKind;
  title: string;
  detail?: string;
  /** 接口失败/未接通时给重试入口 */
  onRetry?: () => void;
  retryLabel?: string;
  /** 额外操作（如返回总览、清除筛选），与重试并列 */
  action?: ReactNode;
  /** inline：嵌在面板内的行内空状态；默认整块居中 */
  inline?: boolean;
}

export default function EmptyState({
  kind, title, detail, onRetry, retryLabel = "重新加载", action, inline,
}: EmptyStateProps) {
  const style = KIND_STYLE[kind];
  const buttons = (onRetry || action) && (
    <span className={inline ? "ml-3 inline-flex flex-wrap gap-2 align-middle" : "mt-3 flex flex-wrap justify-center gap-2"}>
      {onRetry && (
        <button type="button" className="btn btn-ghost" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
      {action}
    </span>
  );
  if (inline) {
    return (
      <div
        className="mx-4 my-3 border-l-[3px] bg-[#f7fafd] px-3 py-2.5 text-[13px] leading-6"
        style={{ borderLeftColor: style.bar }}
        role={kind === "error" ? "alert" : undefined}
      >
        <span className={`font-semibold ${style.title}`}>{title}</span>
        {detail && <span className="text-host-muted"> · {detail}</span>}
        {buttons}
      </div>
    );
  }
  return (
    <div
      className="panel px-4 py-10 text-center"
      role={kind === "error" ? "alert" : undefined}
      aria-busy={kind === "loading" ? true : undefined}
    >
      <div
        className="mx-auto mb-3 h-[3px] w-10"
        style={{ background: style.bar }}
        aria-hidden="true"
      />
      <p className={`text-[15px] font-semibold ${style.title}`}>{title}</p>
      {detail && (
        <p className="mx-auto max-w-[560px] pt-1.5 text-[13px] leading-6 text-host-muted">
          {detail}
        </p>
      )}
      {buttons}
    </div>
  );
}

/**
 * 选中患者类页面（监护/检验/器官/脓毒症/风险/时间轴/AI）共用空状态：
 * 深链患者不存在与当前无在院患者分开说，不静默换人。
 */
export function PatientEmptyState({
  patientNotFound,
}: { patientNotFound: string | null }) {
  if (patientNotFound) {
    return (
      <EmptyState
        kind="not-found"
        title="患者不存在或已出科"
        detail={`链接中的患者（${patientNotFound}）不在当前在院名单中，未自动切换到其他患者，请从总览重新选择。`}
        action={<Link prefetch={false} href="/" className="btn btn-ghost">返回总览</Link>}
      />
    );
  }
  return (
    <EmptyState
      kind="empty"
      title="暂无在院患者"
      detail="当前科室没有在院患者数据，暂无内容可显示。"
      action={<Link prefetch={false} href="/" className="btn btn-ghost">返回总览</Link>}
    />
  );
}
