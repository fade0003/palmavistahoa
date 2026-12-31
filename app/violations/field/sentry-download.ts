import {
  buildCombinedDocx,
  buildResidentZip,
  DOCX_TYPE,
  ZIP_TYPE,
} from "../../../lib/field/sentry-docx";
import { dedupeFieldEntries, hashPhotoBytes, type PhotoFingerprint } from "../../../lib/field/dedupe";
import {
  easternDay,
  filterExportEntries,
  groupByAddress,
  planExportParts,
  type ExportObservation,
  type ExportPlan,
  type SentryExportFilter,
} from "../../../lib/field/sentry-export";
import type { FieldEntry } from "../../../lib/field/types";
import { compressExportBlob } from "./compress-export";

export interface ExportPlanResponse extends ExportPlan {
  day: string;
}

function blobFromBytes(bytes: Uint8Array, type: string): Blob {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy], { type });
}

async function readError(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string };
    return body.error || "Could not export.";
  } catch {
    return "Could not export.";
  }
}

export async function fetchExportPlan(filter: SentryExportFilter): Promise<ExportPlanResponse> {
  const response = await fetch("/violations/field/export", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode: "plan", ...filter }),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(await readError(response));
  return (await response.json()) as ExportPlanResponse;
}

async function loadObservations(entries: FieldEntry[], filter: SentryExportFilter): Promise<ExportObservation[]> {
  const fingerprints = new Map<string, PhotoFingerprint[]>();
  const compressed = new Map<string, ExportObservation["photoFiles"]>();
  for (const entry of entries) {
    if (entry.id.startsWith("local:")) continue;
    const prints: PhotoFingerprint[] = [];
    const photoFiles: ExportObservation["photoFiles"] = [];
    for (const photo of entry.photos) {
      const response = await fetch(photo.url, { cache: "no-store" });
      if (!response.ok) {
        prints.push({ byteSize: photo.byteSize, contentType: photo.contentType });
        continue;
      }
      const blob = await response.blob();
      const original = new Uint8Array(await blob.arrayBuffer());
      prints.push({
        byteSize: original.byteLength,
        contentType: blob.type || photo.contentType,
        contentHash: hashPhotoBytes(original),
      });
      try {
        const bytes = await compressExportBlob(blob);
        photoFiles.push({ id: photo.id, bytes, contentType: "image/jpeg" });
      } catch {
        // Keep going so one bad photo does not block the report.
      }
    }
    fingerprints.set(entry.id, prints);
    compressed.set(entry.id, photoFiles);
  }
  const selected = filterExportEntries(dedupeFieldEntries(entries, fingerprints), filter);
  return selected.map((entry) => ({ ...entry, photoFiles: compressed.get(entry.id) ?? [] }));
}

export async function buildClientExport(options: {
  entries: FieldEntry[];
  filter: SentryExportFilter;
  mode: "combined" | "per-address";
  part?: number;
}): Promise<{ filename: string; blob: Blob; entryIds: string[]; plan: ExportPlan }> {
  const observations = await loadObservations(options.entries, options.filter);
  if (observations.length === 0) throw new Error("No observations match this selection.");
  const groups = groupByAddress(observations);
  const plan = planExportParts(groups);
  const generatedAt = new Date().toISOString();
  const day = easternDay(generatedAt);
  if (options.mode === "per-address") {
    const zip = buildResidentZip(groups, day);
    return {
      filename: zip.filename,
      blob: blobFromBytes(zip.bytes, ZIP_TYPE),
      entryIds: plan.entryIds,
      plan,
    };
  }
  const partCount = plan.parts.length;
  const partNumber = options.part ?? 1;
  const part = plan.parts[partNumber - 1];
  if (!part) throw new Error("That part is not in this export.");
  const partGroups = groups
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => part.entryIds.includes(entry.id)),
    }))
    .filter((group) => group.entries.length > 0);
  const doc = buildCombinedDocx({
    groups: partGroups,
    filter: options.filter,
    generatedAt,
    part: partNumber,
    partCount,
  });
  return {
    filename: doc.filename,
    blob: blobFromBytes(doc.bytes, DOCX_TYPE),
    entryIds: plan.entryIds,
    plan,
  };
}

export async function shareExportFile(filename: string, blob: Blob): Promise<void> {
  const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
  const nav = navigator as Navigator & { canShare?: (data: ShareData) => boolean };
  if (typeof nav.share === "function" && nav.canShare?.({ files: [file] })) {
    await nav.share({ files: [file], title: filename });
    return;
  }
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}
