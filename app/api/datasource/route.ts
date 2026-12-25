import { NextResponse } from "next/server";
import { getAdapter } from "@/lib/adapters";
import { DatasourceUnavailableError, datasourceStatus } from "@/lib/datasource";
import { agentStatus } from "@/lib/agent";
import { databaseStatus } from "@/lib/mongo";

export const dynamic = "force-dynamic";

/** GET /api/datasource — 当前数据源模式与连接状态（不泄露地址与密钥） */
export async function GET() {
  try {
    const status = await getAdapter().status();
    return NextResponse.json({ datasource: status, agent: agentStatus() });
  } catch (error) {
    if (error instanceof DatasourceUnavailableError) {
      return NextResponse.json({
        datasource: { ...error.status, database: await databaseStatus() },
        agent: agentStatus(),
      });
    }
    return NextResponse.json({
      datasource: { ...datasourceStatus({ ok: false }), database: await databaseStatus() },
      agent: agentStatus(),
    });
  }
}
