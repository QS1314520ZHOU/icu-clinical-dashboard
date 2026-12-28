import { RISK_LABEL, type RiskLevel } from "@/lib/types";

const STYLE: Record<RiskLevel, string> = {
  high: "bg-[#fdecec] text-risk-high border-[#f3c2c2]",
  warn: "bg-[#fdf3e3] text-risk-warn border-[#f0dcbb]",
  watch: "bg-[#fbf6e0] text-risk-watch border-[#ece0b0]",
  stable: "bg-[#e9f5ee] text-risk-stable border-[#c4e2d0]",
};

export const RISK_BAR: Record<RiskLevel, string> = {
  high: "#c92a2a",
  warn: "#b45309",
  watch: "#8a6d00",
  stable: "#1e7a46",
};

/** 风险标签：颜色之外始终带文字。 */
export default function RiskBadge({ level }: { level: RiskLevel }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded border px-1.5 text-[12px] font-semibold leading-5 ${STYLE[level]}`}>
      {RISK_LABEL[level]}
    </span>
  );
}
