// Builds sample Sentry export files from fake fixture observations only.
// Writes outside the repo so no export artifacts are committed.

import { mkdirSync, writeFileSync } from "node:fs";
import { encode as encodeJpeg } from "jpeg-js";
import { compressPhotoForExport } from "../lib/field/compress-export.ts";
import { buildCombinedDocx, buildResidentDocx, buildResidentZip } from "../lib/field/sentry-docx.ts";
import { groupByAddress, type ExportObservation } from "../lib/field/sentry-export.ts";
import type { FieldEntry } from "../lib/field/types.ts";

const outDir = process.argv[2] || "/opt/cursor/artifacts";

function fakeJpeg(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const stripe = x % 40 < 20 ? 18 : 0;
      data[i] = Math.min(255, rgb[0] + stripe);
      data[i + 1] = Math.min(255, rgb[1] + stripe);
      data[i + 2] = Math.min(255, rgb[2] + stripe);
      data[i + 3] = 255;
    }
  }
  const encoded = encodeJpeg({ data, width, height }, 90);
  return encoded.data instanceof Uint8Array ? encoded.data : new Uint8Array(encoded.data);
}

function entry(overrides: Partial<FieldEntry>): FieldEntry {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    homeId: "abc12345",
    address: "104 Example Ct",
    kind: "issue",
    violationKey: null,
    disposition: null,
    category: "Lawn/landscaping",
    note: "FIXTURE: sample lawn observation",
    lat: null,
    lon: null,
    authorEmail: "board@example.test",
    createdAt: "2026-12-28T15:00:00.000Z",
    updatedAt: "2026-12-28T15:00:00.000Z",
    sentryDate: null,
    sentryCode: null,
    sentryDescription: null,
    sentryStatus: null,
    reportStatus: "pending",
    sentAt: null,
    photos: [{ id: "photo-1", url: "/violations/field/photos/photo-1" }],
    ...overrides,
  };
}

async function compressed(bytes: Uint8Array) {
  const photo = await compressPhotoForExport(bytes);
  return [{ id: "photo-1", bytes: photo.bytes, contentType: photo.contentType }];
}

const observations: ExportObservation[] = [
  {
    ...entry({}),
    photoFiles: await compressed(fakeJpeg(1800, 1200, [46, 125, 50])),
  },
  {
    ...entry({
      id: "22222222-2222-2222-2222-222222222222",
      kind: "note",
      category: null,
      note: "FIXTURE: trash cart still at the curb",
      createdAt: "2026-12-29T16:30:00.000Z",
      photos: [],
    }),
    photoFiles: [],
  },
  {
    ...entry({
      id: "33333333-3333-3333-3333-333333333333",
      homeId: "def67890",
      address: "200 Sample Ln",
      category: "Mailbox",
      note: "FIXTURE: mailbox post leaning",
      createdAt: "2026-12-30T14:00:00.000Z",
    }),
    photoFiles: await compressed(fakeJpeg(1600, 900, [30, 64, 120])),
  },
];

mkdirSync(outDir, { recursive: true });
const groups = groupByAddress(observations);
const combined = buildCombinedDocx({
  groups,
  filter: { status: "pending" },
  generatedAt: "2026-12-31T16:00:00.000Z",
});
writeFileSync(`${outDir}/sample_sentry_combined.docx`, combined.bytes);
writeFileSync(`${outDir}/${buildResidentDocx(groups[0], "2026-12-31").filename}`, buildResidentDocx(groups[0], "2026-12-31").bytes);
const zip = buildResidentZip(groups, "2026-12-31");
writeFileSync(`${outDir}/sample_sentry_per_address.zip`, zip.bytes);
console.log(`Wrote sample exports to ${outDir}`);
