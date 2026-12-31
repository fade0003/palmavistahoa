import { compareAddresses } from "./address-sort.ts";
import type { FieldEntry } from "./types.ts";

export const EASTERN = "America/New_York";
export const EMAIL_BUDGET_BYTES = 18 * 1024 * 1024;
export const DOCX_OVERHEAD_BYTES = 48 * 1024;

export type ExportStatusFilter = "pending" | "all";

export interface SentryExportFilter {
  status: ExportStatusFilter;
  from?: string;
  to?: string;
  homeIds?: string[];
}

export interface ExportPhotoBytes {
  id: string;
  bytes: Uint8Array;
  contentType: string;
}

export interface ExportObservation extends FieldEntry {
  photoFiles: ExportPhotoBytes[];
}

export interface AddressGroup {
  homeId: string;
  address: string;
  entries: ExportObservation[];
}

export interface ExportPartPlan {
  part: number;
  entryIds: string[];
  addresses: string[];
  estimatedBytes: number;
}

export interface ExportPlan {
  entryIds: string[];
  observationCount: number;
  addressCount: number;
  estimatedBytes: number;
  tooLarge: boolean;
  parts: ExportPartPlan[];
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function easternDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: EASTERN,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

export function cleanDay(value: unknown): string | undefined {
  if (value == null || value === "") return undefined;
  if (typeof value !== "string" || !DAY.test(value.trim())) {
    throw new Error("Date must be YYYY-MM-DD.");
  }
  return value.trim();
}

export function observationKindLabel(entry: Pick<FieldEntry, "kind" | "category" | "disposition">): string {
  if (entry.kind === "issue") return entry.category ? `New issue · ${entry.category}` : "New issue";
  if (entry.kind === "note") return "Property note";
  return entry.disposition === "resolved" ? "Field check · resolved" : "Field check · still open";
}

export function observationCategories(entries: FieldEntry[]): string[] {
  const labels = new Set<string>();
  for (const entry of entries) labels.add(observationKindLabel(entry));
  return [...labels];
}

export function isSavedObservation(entry: Pick<FieldEntry, "id">): boolean {
  return !entry.id.startsWith("local:");
}

export function matchesExportFilter(entry: FieldEntry, filter: SentryExportFilter): boolean {
  if (!isSavedObservation(entry)) return false;
  if (filter.status === "pending" && entry.reportStatus === "sent") return false;
  if (filter.homeIds && filter.homeIds.length > 0 && !filter.homeIds.includes(entry.homeId)) return false;
  const day = easternDay(entry.createdAt);
  if (filter.from && day < filter.from) return false;
  if (filter.to && day > filter.to) return false;
  return true;
}

export function filterExportEntries(entries: FieldEntry[], filter: SentryExportFilter): FieldEntry[] {
  return entries.filter((entry) => matchesExportFilter(entry, filter));
}

export function groupByAddress(entries: ExportObservation[]): AddressGroup[] {
  const groups = new Map<string, AddressGroup>();
  for (const entry of entries) {
    const key = `${entry.homeId}\n${entry.address}`;
    const existing = groups.get(key);
    if (existing) existing.entries.push(entry);
    else groups.set(key, { homeId: entry.homeId, address: entry.address, entries: [entry] });
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.entries.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  list.sort((a, b) => compareAddresses(a.address, b.address) || a.homeId.localeCompare(b.homeId));
  return list;
}

export function estimateGroupBytes(group: AddressGroup): number {
  let bytes = 12 * 1024;
  for (const entry of group.entries) {
    bytes += 2048 + entry.note.length;
    for (const photo of entry.photoFiles) bytes += photo.bytes.byteLength;
    if (entry.photoFiles.length === 0) {
      bytes += entry.photos.length * 280 * 1024;
    }
  }
  return bytes;
}

export function planExportParts(
  groups: AddressGroup[],
  budget = EMAIL_BUDGET_BYTES,
): ExportPlan {
  const entryIds = groups.flatMap((group) => group.entries.map((entry) => entry.id));
  const estimatedBytes =
    DOCX_OVERHEAD_BYTES + groups.reduce((sum, group) => sum + estimateGroupBytes(group), 0);
  const parts: ExportPartPlan[] = [];
  let current: AddressGroup[] = [];
  let currentBytes = DOCX_OVERHEAD_BYTES;

  const flush = () => {
    if (current.length === 0) return;
    parts.push({
      part: parts.length + 1,
      entryIds: current.flatMap((group) => group.entries.map((entry) => entry.id)),
      addresses: current.map((group) => group.address),
      estimatedBytes: currentBytes,
    });
    current = [];
    currentBytes = DOCX_OVERHEAD_BYTES;
  };

  for (const group of groups) {
    const size = estimateGroupBytes(group);
    if (current.length > 0 && currentBytes + size > budget) flush();
    current.push(group);
    currentBytes += size;
  }
  flush();

  return {
    entryIds,
    observationCount: entryIds.length,
    addressCount: groups.length,
    estimatedBytes,
    tooLarge: estimatedBytes > budget || parts.length > 1,
    parts: parts.length > 0 ? parts : [{ part: 1, entryIds: [], addresses: [], estimatedBytes: DOCX_OVERHEAD_BYTES }],
  };
}

export function formatExportRange(filter: SentryExportFilter, entries: FieldEntry[]): string {
  if (filter.from || filter.to) {
    const start = filter.from ?? "earliest";
    const end = filter.to ?? "latest";
    return `${start} to ${end}`;
  }
  if (entries.length === 0) return "No observations in this selection";
  const days = entries.map((entry) => easternDay(entry.createdAt)).sort();
  return `${days[0]} to ${days[days.length - 1]}`;
}

export function sentryMailto(options: {
  to?: string;
  address: string;
  notes: string[];
}): string {
  const subject = `Palma Vista HOA field observations — ${options.address}`;
  const body = [
    "Sentry Management,",
    "",
    `Please see the Palma Vista HOA field observations for ${options.address}.`,
    "Photos are in the Word document exported from the violations map; please attach that file to this email.",
    "",
    ...options.notes,
    "",
    "Thank you,",
    "Palma Vista Homeowners Association",
    "Board of Directors",
  ].join("\n");
  const recipient = options.to?.trim() ? encodeURIComponent(options.to.trim()) : "";
  return `mailto:${recipient}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
