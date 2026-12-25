import { NextResponse } from "next/server";
import { DatasourceUnavailableError } from "./datasource";

export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function parseHour(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 24 * 30) return null;
  return value;
}

export function handleAdapterError(error: unknown) {
  if (error instanceof DatasourceUnavailableError) {
    return NextResponse.json(
      { error: error.message, datasource: error.status },
      { status: 503 },
    );
  }
  throw error;
}
