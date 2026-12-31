import type { FieldEntry, FieldPhoto } from "./types.ts";

/** Duplicate saves in production landed within 2 seconds. Five seconds covers that burst. */
export const DUPLICATE_WINDOW_MS = 5000;

export interface PhotoFingerprint {
  byteSize?: number;
  contentType?: string;
  contentHash?: string;
}

function createdMs(iso: string): number {
  const value = Date.parse(iso);
  return Number.isNaN(value) ? 0 : value;
}

function photoToken(photo: FieldPhoto | PhotoFingerprint): string {
  if ("contentHash" in photo && photo.contentHash) return `h:${photo.contentHash}`;
  const size = "byteSize" in photo ? photo.byteSize : undefined;
  const type = "contentType" in photo ? photo.contentType : undefined;
  if (size != null || type) return `m:${size ?? ""}:${type ?? ""}`;
  if ("id" in photo) return `id:${photo.id}`;
  return "unknown";
}

export function photoSignature(
  entry: Pick<FieldEntry, "photos">,
  fingerprints?: readonly PhotoFingerprint[],
): string {
  if (fingerprints && fingerprints.length > 0) {
    return fingerprints.map((photo) => photoToken(photo)).join("|");
  }
  return entry.photos.map((photo) => photoToken(photo)).join("|");
}

export function observationMatchKey(
  entry: Pick<FieldEntry, "homeId" | "kind" | "category" | "disposition" | "violationKey" | "note" | "authorEmail" | "photos">,
  fingerprints?: readonly PhotoFingerprint[],
): string {
  return [
    entry.homeId,
    entry.kind,
    entry.category ?? "",
    entry.disposition ?? "",
    entry.violationKey ?? "",
    entry.note.trim(),
    entry.authorEmail.trim().toLowerCase(),
    photoSignature(entry, fingerprints),
  ].join("\n");
}

function earlier(a: FieldEntry, b: FieldEntry): boolean {
  const byTime = a.createdAt.localeCompare(b.createdAt);
  if (byTime !== 0) return byTime < 0;
  return a.id.localeCompare(b.id) < 0;
}

function withGroupStatus(kept: FieldEntry, members: FieldEntry[]): FieldEntry {
  const sent = members.filter((entry) => entry.reportStatus === "sent");
  if (sent.length === 0) return kept;
  const sentAt = sent
    .map((entry) => entry.sentAt)
    .filter((value): value is string => Boolean(value))
    .sort()[0] ?? kept.sentAt;
  return { ...kept, reportStatus: "sent", sentAt };
}

export interface DuplicateGroup {
  kept: FieldEntry;
  members: FieldEntry[];
}

/**
 * Same home, author, kind/category/disposition, note, and photo fingerprint,
 * created within DUPLICATE_WINDOW_MS of the earliest copy.
 * The kept copy is the earliest created_at, then the lowest id.
 */
export function groupDuplicateEntries(
  entries: readonly FieldEntry[],
  fingerprintsById?: ReadonlyMap<string, readonly PhotoFingerprint[]>,
): DuplicateGroup[] {
  const ordered = [...entries].sort((a, b) => (earlier(a, b) ? -1 : earlier(b, a) ? 1 : 0));
  const groups: DuplicateGroup[] = [];
  for (const entry of ordered) {
    const key = observationMatchKey(entry, fingerprintsById?.get(entry.id));
    const match = groups.find((group) => {
      const keptKey = observationMatchKey(group.kept, fingerprintsById?.get(group.kept.id));
      if (keptKey !== key) return false;
      return Math.abs(createdMs(entry.createdAt) - createdMs(group.kept.createdAt)) <= DUPLICATE_WINDOW_MS;
    });
    if (match) match.members.push(entry);
    else groups.push({ kept: entry, members: [entry] });
  }
  return groups.map((group) => ({
    kept: withGroupStatus(group.kept, group.members),
    members: group.members,
  }));
}

export function dedupeFieldEntries(
  entries: readonly FieldEntry[],
  fingerprintsById?: ReadonlyMap<string, readonly PhotoFingerprint[]>,
): FieldEntry[] {
  return groupDuplicateEntries(entries, fingerprintsById).map((group) => group.kept);
}

export function expandDuplicateIds(entries: readonly FieldEntry[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  const expanded = new Set<string>();
  for (const group of groupDuplicateEntries(entries)) {
    if (group.members.some((entry) => wanted.has(entry.id))) {
      for (const entry of group.members) expanded.add(entry.id);
    }
  }
  for (const id of ids) expanded.add(id);
  return [...expanded];
}

export function hashPhotoBytes(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index];
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}
