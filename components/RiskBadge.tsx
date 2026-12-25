import { RISK_LABEL, type RiskLevel } from "@/lib/types";

const STYLE: Record<RiskLevel, string> = {
  high: "bg-[#fdecec] text-risk-high border-[#f3c2c2]",
  warn: "bg-[#fdf3e3] text-risk-warn border-[#f0dcbb]",
  watch: "bg-[#fbf6e0] text-risk-watch border-[#ece0b0]",
  stable: "bg-[#e9f5ee] text-risk-stable border-[#c4e2d0]",
};

export const RISK_BAR: Record<RiskLevel, string> = {
  high: "#c92a2a",
  warn: "#d97706",
  watch: "#b58900",
  stable: "#2e8b57",
};

/** 风险标签：颜色之外始终带文字。 */
export default function RiskBadge({ level }: { level: RiskLevel }) {
  return (
    <span className={`inline-block border px-1.5 py-px text-[12px] font-semibold leading-5 ${STYLE[level]}`}>
      {RISK_LABEL[level]}
    </span>
  );
}
