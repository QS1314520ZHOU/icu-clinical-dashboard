"use client";

/**
 * 抗生素时效面板（规则计算，非 AI）：首剂距识别、疗程天数、
 * 培养送检与回报。嵌脓毒症页与患者概览，共用同一口径
 * （lib/antibiotic-timeliness.ts）；超 1 小时未首剂标红，
 * 缺失明示不编造，只提示核查不下医嘱。
 */
import { antibioticTimeliness } from "@/lib/antibiotic-timeliness";
import type { Intervention } from "@/lib/types";
import type { ExamResult } from "@/lib/workspace-data";
import { hourFormatter, type TimeCtx } from "./clinical-panels";

export default function AntibioticPanel({
  interventions, exams, ctx, suspectedInfectionHour, demo,
}: {
  interventions: Intervention[];
  exams: ExamResult[];
  ctx: TimeCtx;
  suspectedInfectionHour: number | null;
  demo: boolean;
}) {
  const fmtHour = hourFormatter(ctx);
  const result = antibioticTimeliness({
    interventions,
    cultureExams: exams.filter((e) => e.category === "培养"),
    nowHour: ctx.snapshotHour,
    suspectedInfectionHour,
    cultureReportAvailable: demo,
  });
  const overdue = result.firstDoseStatus === "overdue-missing"
    || result.firstDoseStatus === "late";
  const firstDoseText = (() => {
    switch (result.firstDoseStatus) {
      case "timely":
        return `首剂距识别 ${result.firstDoseDelayMinutes} 分钟（1 小时目标内）`;
      case "late":
        return `首剂距识别 ${result.firstDoseDelayMinutes} 分钟（超过 1 小时目标）`;
      case "overdue-missing":
        return `超 1 小时未首剂（已超时 ${Math.abs(result.remainingMinutes ?? 0)} 分钟）`;
      case "due":
        return `未首剂，距 1 小时目标还剩 ${result.remainingMinutes} 分钟`;
      case "already-on":
        return `识别前已在用（${result.preExistingLabel}）`;
      default:
        return "识别时间未知，无法判定";
    }
  })();

  return (
    <section className="panel">
      <h2 className="panel-title">
        抗生素时效
        {demo && <span className="tag-demo">演示</span>}
        <span className="text-[12px] font-normal text-host-muted">
          规则提醒，只提示核查
        </span>
      </h2>
      <div className="space-y-1.5 px-4 py-3 text-[13px] leading-6">
        <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
          <span>
            识别参考{" "}
            <strong className="tabular-nums">
              {result.recognitionHour === null
                ? "未知" : fmtHour(result.recognitionHour)}
            </strong>
          </span>
          <span className={overdue ? "font-semibold text-risk-high" : ""}>
            {firstDoseText}
            {result.firstDoseLabel && result.firstDoseHour !== null
              ? ` · ${result.firstDoseLabel} ${fmtHour(result.firstDoseHour)}` : ""}
          </span>
        </div>
        <div>
          疗程{" "}
          {result.courses.length === 0
            ? <span className="text-host-muted">无抗生素记录（记录缺失不等于未治疗）</span>
            : result.courses.map((course) => (
              <span key={`${course.label}-${course.startHour}`} className="mr-4">
                {course.label}{" "}
                <strong className="tabular-nums">
                  {course.active ? `第 ${course.days} 天` : `已停用（共 ${course.days} 天）`}
                </strong>
                <span className="ml-2 text-host-muted tabular-nums">
                  {fmtHour(course.startHour)} 起
                  {course.endHour !== null && !course.active
                    ? `，${fmtHour(course.endHour)} 停` : ""}
                </span>
              </span>
            ))}
        </div>
        <div>
          培养{" "}
          <span className={
            result.culture.reportStatus === "待回报"
              || result.culture.sentHour === null
              ? "text-risk-warn" : ""
          }>
            {result.culture.line}
          </span>
          {result.culture.sentHour !== null && (
            <span className="ml-2 text-host-muted tabular-nums">
              送检 {fmtHour(result.culture.sentHour)}
            </span>
          )}
        </div>
        {overdue && (
          <p className="border border-[#f3c2c2] bg-[#fdecec] px-3 py-1.5 font-semibold text-risk-high">
            {result.firstDoseStatus === "overdue-missing"
              ? "识别后超过 1 小时仍无首剂记录，需立即核对医嘱与执行记录。"
              : "首剂超过 1 小时目标，需复盘识别到执行的卡点。"}
          </p>
        )}
      </div>
    </section>
  );
}
