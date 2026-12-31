import { compressPhotoForExportOrNull } from "../../../lib/field/compress-export";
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
} from "../../../lib/field/sentry-export";
import type { ExportRequest } from "../../../lib/field/export-request";
import { FieldInputError } from "../../../lib/field/validate";
import { listEntries, readPhotoBytes } from "./store";

const PRIVATE = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
};

async function loadObservations(
  db: D1Database,
  bucket: R2Bucket | undefined,
  request: ExportRequest,
): Promise<ExportObservation[]> {
  const listed = await listEntries(db, null);
  if (request.mode === "plan") {
    return filterExportEntries(dedupeFieldEntries(listed), request.filter).map((entry) => ({
      ...entry,
      photoFiles: [],
    }));
  }

  const fingerprints = new Map<string, PhotoFingerprint[]>();
  const originals = new Map<string, Uint8Array>();
  for (const entry of listed) {
    const prints: PhotoFingerprint[] = [];
    for (const photo of entry.photos) {
      const original = await readPhotoBytes(db, bucket, photo.id);
      if (!original) {
        prints.push({ byteSize: photo.byteSize, contentType: photo.contentType });
        continue;
      }
      originals.set(photo.id, original.bytes);
      prints.push({
        byteSize: original.bytes.byteLength,
        contentType: original.contentType,
        contentHash: hashPhotoBytes(original.bytes),
      });
    }
    fingerprints.set(entry.id, prints);
  }

  const selected = filterExportEntries(dedupeFieldEntries(listed, fingerprints), request.filter);
  const observations: ExportObservation[] = [];
  for (const entry of selected) {
    const photoFiles = [];
    for (const photo of entry.photos) {
      const bytes = originals.get(photo.id);
      if (!bytes) continue;
      const compressed = await compressPhotoForExportOrNull(bytes);
      if (!compressed) continue;
      photoFiles.push({
        id: photo.id,
        bytes: compressed.bytes,
        contentType: compressed.contentType,
      });
    }
    observations.push({ ...entry, photoFiles });
  }
  return observations;
}

function fileResponse(bytes: Uint8Array, filename: string, contentType: string): Response {
  const encoded = encodeURIComponent(filename);
  return new Response(bytes, {
    headers: {
      ...PRIVATE,
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename.replace(/"/g, "")}"; filename*=UTF-8''${encoded}`,
    },
  });
}

export async function exportFieldReport(
  db: D1Database,
  bucket: R2Bucket | undefined,
  request: ExportRequest,
): Promise<Response> {
  if (!bucket) {
    const listed = dedupeFieldEntries(await listEntries(db, null));
    const selected = filterExportEntries(listed, request.filter);
    if (selected.some((entry) => entry.photos.length > 0)) {
      throw new FieldInputError("Field photos are not configured.", 503);
    }
  }
  const observations = await loadObservations(db, bucket, request);
  const groups = groupByAddress(observations);
  const plan = planExportParts(groups);
  const generatedAt = new Date().toISOString();
  const day = easternDay(generatedAt);

  if (request.mode === "plan") {
    return Response.json(
      {
        ...plan,
        day,
        entryIds: plan.entryIds,
      },
      { headers: { ...PRIVATE, "Content-Type": "application/json; charset=utf-8" } },
    );
  }

  if (observations.length === 0) {
    throw new FieldInputError("No observations match this selection.", 404);
  }

  if (request.mode === "per-address") {
    const zip = buildResidentZip(groups, day);
    return fileResponse(zip.bytes, zip.filename, ZIP_TYPE);
  }

  const partCount = plan.parts.length;
  const partNumber = request.part ?? 1;
  if (partNumber > partCount) throw new FieldInputError("That part is not in this export.");
  const part = plan.parts[partNumber - 1];
  const partGroups = groups
    .map((group) => ({
      ...group,
      entries: group.entries.filter((entry) => part.entryIds.includes(entry.id)),
    }))
    .filter((group) => group.entries.length > 0);
  const doc = buildCombinedDocx({
    groups: partGroups,
    filter: request.filter,
    generatedAt,
    part: partNumber,
    partCount,
  });
  return fileResponse(doc.bytes, doc.filename, DOCX_TYPE);
}
