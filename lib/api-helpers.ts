import { NextResponse } from "next/server";
import { DatasourceUnavailableError } from "./datasource";
import { MongoConfigError, MongoUnavailableError } from "./mongo";
import { MongoConcurrencyError, MongoMirrorError } from "./mongo-repository";

export function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

export function parseHour(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 24 * 30) return null;
  return value;
}

export function parseAsOf(raw: string | null): Date | null | "invalid" {
  if (raw === null) return null;
  const time = new Date(raw).getTime();
  if (!Number.isFinite(time)) return "invalid";
  return new Date(time);
}

export function parsePage(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0 || value > 100000) return null;
  return value;
}

export function handleAdapterError(error: unknown) {
  if (error instanceof DatasourceUnavailableError) {
    return NextResponse.json(
      { error: error.message, datasource: error.status },
      { status: error.httpStatus },
    );
  }
  if (error instanceof MongoConcurrencyError) {
    return NextResponse.json({ error: error.message }, { status: 409 });
  }
  if (
    error instanceof MongoUnavailableError
    || error instanceof MongoConfigError
    || error instanceof MongoMirrorError
  ) {
    return NextResponse.json({ error: error.message }, { status: 503 });
  }
  throw error;
}
