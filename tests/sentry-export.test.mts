import assert from "node:assert/strict";
import { test } from "node:test";
import { encode as encodeJpeg } from "jpeg-js";
import { compareAddresses } from "../lib/field/address-sort.ts";
import { compressPhotoForExport, EXPORT_MAX_EDGE } from "../lib/field/compress-export.ts";
import { parseExportRequest } from "../lib/field/export-request.ts";
import { readJpegOrientation } from "../lib/field/exif-orientation.ts";
import { solidPng } from "../lib/field/png.ts";
import {
  buildCombinedDocx,
  buildResidentDocx,
  buildResidentZip,
  residentDocxFilename,
} from "../lib/field/sentry-docx.ts";
import {
  filterExportEntries,
  groupByAddress,
  planExportParts,
  sentryMailto,
  type ExportObservation,
} from "../lib/field/sentry-export.ts";
import type { FieldEntry } from "../lib/field/types.ts";
import { listZipNames } from "../lib/field/zip.ts";

function entry(overrides: Partial<FieldEntry> = {}): FieldEntry {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    homeId: "abc12345",
    address: "104 Example Ct",
    kind: "issue",
    violationKey: null,
    disposition: null,
    category: "Lawn/landscaping",
    note: "FIXTURE: tall grass",
    lat: 28.5,
    lon: -81.46,
    authorEmail: "board@example.test",
    createdAt: "2026-12-30T15:00:00.000Z",
    updatedAt: "2026-12-30T15:00:00.000Z",
    sentryDate: null,
    sentryCode: null,
    sentryDescription: null,
    sentryStatus: null,
    reportStatus: "pending",
    sentAt: null,
    photos: [],
    ...overrides,
  };
}

function jpegBytes(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 40;
    data[i + 1] = 120;
    data[i + 2] = 60;
    data[i + 3] = 255;
  }
  const encoded = encodeJpeg({ data, width, height }, 90);
  return encoded.data instanceof Uint8Array ? encoded.data : new Uint8Array(encoded.data);
}

function observation(base: FieldEntry, photo?: Uint8Array): ExportObservation {
  return {
    ...base,
    photoFiles: photo ? [{ id: "photo-1", bytes: photo, contentType: "image/jpeg" }] : [],
  };
}

test("addresses sort by street then house number", () => {
  const sorted = ["200 Sample Ln", "12 Example Ct", "104 Example Ct", "9 Sample Ln"].sort(compareAddresses);
  assert.deepEqual(sorted, ["12 Example Ct", "104 Example Ct", "9 Sample Ln", "200 Sample Ln"]);
});

test("export defaults to observations not yet marked sent", () => {
  const parsed = parseExportRequest({});
  assert.equal(parsed.filter.status, "pending");
  assert.equal(parsed.mode, "combined");
  const pending = entry();
  const sent = entry({
    id: "22222222-2222-2222-2222-222222222222",
    reportStatus: "sent",
    sentAt: "2026-12-31T12:00:00.000Z",
  });
  const local = entry({ id: "local:1" });
  assert.deepEqual(
    filterExportEntries([pending, sent, local], parsed.filter).map((item) => item.id),
    [pending.id],
  );
  assert.equal(filterExportEntries([pending, sent], { status: "all" }).length, 2);
});

test("export request accepts a date range and selected homes", () => {
  const parsed = parseExportRequest({
    mode: "per-address",
    status: "all",
    from: "2026-12-01",
    to: "2026-12-31",
    homeIds: ["abc12345"],
  });
  assert.equal(parsed.mode, "per-address");
  const kept = filterExportEntries(
    [
      entry(),
      entry({ id: "33333333-3333-3333-3333-333333333333", homeId: "def67890", address: "200 Sample Ln" }),
      entry({ id: "44444444-4444-4444-4444-444444444444", createdAt: "2026-11-01T15:00:00.000Z" }),
    ],
    parsed.filter,
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].address, "104 Example Ct");
});

test("combined docx has a title page, summary, and embedded photo", () => {
  const photo = jpegBytes(80, 60);
  const groups = groupByAddress([
    observation(entry({ address: "200 Sample Ln", homeId: "def67890" })),
    observation(entry(), photo),
  ]);
  const doc = buildCombinedDocx({
    groups,
    filter: { status: "pending" },
    generatedAt: "2026-12-31T16:00:00.000Z",
  });
  const names = listZipNames(doc.bytes);
  assert.ok(names.includes("word/document.xml"));
  assert.ok(names.includes("word/media/image1.jpg"));
  const xml = new TextDecoder().decode(doc.bytes);
  assert.match(xml, /Palma Vista HOA/);
  assert.match(xml, /Violation Observations for Sentry Management/);
  assert.match(xml, /104 Example Ct/);
  assert.match(xml, /200 Sample Ln/);
  assert.match(xml, /FIXTURE: tall grass/);
  assert.doesNotMatch(xml, /board@example.test/);
  assert.ok(doc.bytes.byteLength > 1000);
});

test("per-address files stay self-contained and neutrally worded", () => {
  const photo = jpegBytes(64, 48);
  const group = groupByAddress([observation(entry(), photo)])[0];
  const doc = buildResidentDocx(group, "2026-12-31");
  assert.equal(doc.filename, "104 Example Ct - 2026-12-31.docx");
  assert.equal(residentDocxFilename("104 Example Ct", "2026-12-31"), doc.filename);
  const xml = new TextDecoder().decode(doc.bytes);
  assert.match(xml, /104 Example Ct/);
  assert.match(xml, /Property observations recorded/);
  assert.match(xml, /FIXTURE: tall grass/);
  assert.doesNotMatch(xml, /200 Sample Ln/);
  assert.doesNotMatch(xml, /board@example.test/);
  assert.doesNotMatch(xml, /Sentry Management/);
  assert.doesNotMatch(xml, /not sent/);
  const zip = buildResidentZip(
    groupByAddress([
      observation(entry(), photo),
      observation(entry({ id: "55555555-5555-5555-5555-555555555555", homeId: "def67890", address: "200 Sample Ln" })),
    ]),
    "2026-12-31",
  );
  const names = listZipNames(zip.bytes);
  assert.deepEqual(names, ["104 Example Ct - 2026-12-31.docx", "200 Sample Ln - 2026-12-31.docx"]);
});

test("export compression resizes, writes JPEG, and drops oversized edges", async () => {
  const original = jpegBytes(2000, 1200);
  const compressed = await compressPhotoForExport(original);
  assert.equal(compressed.contentType, "image/jpeg");
  assert.equal(compressed.bytes[0], 0xff);
  assert.equal(compressed.bytes[1], 0xd8);
  assert.ok(Math.max(compressed.width, compressed.height) <= EXPORT_MAX_EDGE);
  assert.equal(readJpegOrientation(compressed.bytes), 1);
  const png = solidPng(32, 24, [20, 80, 40]);
  const fromPng = await compressPhotoForExport(png);
  assert.equal(fromPng.contentType, "image/jpeg");
});

test("large combined exports can be split into parts", () => {
  const groups = groupByAddress([
    observation(entry(), jpegBytes(40, 30)),
    observation(entry({ id: "66666666-6666-6666-6666-666666666666", homeId: "def67890", address: "200 Sample Ln" })),
  ]);
  const plan = planExportParts(groups, 20 * 1024);
  assert.ok(plan.parts.length >= 1);
  assert.equal(plan.observationCount, 2);
});

test("mailto draft names the address and asks to attach the Word file", () => {
  const mail = sentryMailto({
    address: "104 Example Ct",
    notes: ["2026-12-30: FIXTURE: tall grass"],
  });
  const decoded = decodeURIComponent(mail);
  assert.match(decoded, /104 Example Ct/);
  assert.match(decoded, /Word document/);
  assert.match(decoded, /FIXTURE: tall grass/);
  assert.doesNotMatch(decoded, /board@example.test/);
});
