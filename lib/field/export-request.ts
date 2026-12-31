import { cleanDay, type ExportStatusFilter, type SentryExportFilter } from "./sentry-export.ts";
import { cleanHomeId, FieldInputError } from "./validate.ts";

export type ExportMode = "plan" | "combined" | "per-address";

export interface ExportRequest {
  mode: ExportMode;
  filter: SentryExportFilter;
  part?: number;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new FieldInputError("Export request must be JSON.");
  }
  return value as Record<string, unknown>;
}

function cleanStatus(value: unknown): ExportStatusFilter {
  if (value == null || value === "" || value === "pending") return "pending";
  if (value === "all") return "all";
  throw new FieldInputError("Status must be pending or all.");
}

function cleanMode(value: unknown): ExportMode {
  if (value == null || value === "" || value === "combined") return "combined";
  if (value === "plan" || value === "per-address") return value;
  throw new FieldInputError("Export mode must be plan, combined, or per-address.");
}

function cleanHomeIds(value: unknown): string[] | undefined {
  if (value == null) return undefined;
  if (!Array.isArray(value)) throw new FieldInputError("Home ids must be a list.");
  if (value.length === 0) return undefined;
  if (value.length > 250) throw new FieldInputError("Too many homes selected.");
  return [...new Set(value.map((id) => cleanHomeId(id)))];
}

function cleanPart(value: unknown): number | undefined {
  if (value == null || value === "") return undefined;
  const part = typeof value === "number" ? value : Number(value);
  if (!Number.isInteger(part) || part < 1 || part > 50) {
    throw new FieldInputError("Part must be a positive number.");
  }
  return part;
}

export function parseExportRequest(input: unknown): ExportRequest {
  const body = asRecord(input);
  let from: string | undefined;
  let to: string | undefined;
  try {
    from = cleanDay(body.from);
    to = cleanDay(body.to);
  } catch {
    throw new FieldInputError("Date must be YYYY-MM-DD.");
  }
  if (from && to && from > to) throw new FieldInputError("The start date must be on or before the end date.");
  return {
    mode: cleanMode(body.mode),
    part: cleanPart(body.part),
    filter: {
      status: cleanStatus(body.status),
      from,
      to,
      homeIds: cleanHomeIds(body.homeIds),
    },
  };
}

export function parseExportQuery(url: URL): ExportRequest {
  const homeIds = url.searchParams.getAll("homeId");
  return parseExportRequest({
    mode: url.searchParams.get("mode") ?? "combined",
    status: url.searchParams.get("status") ?? "pending",
    from: url.searchParams.get("from") ?? undefined,
    to: url.searchParams.get("to") ?? undefined,
    homeIds: homeIds.length ? homeIds : undefined,
    part: url.searchParams.get("part") ?? undefined,
  });
}
