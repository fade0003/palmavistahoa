import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  DUPLICATE_WINDOW_MS,
  dedupeFieldEntries,
  expandDuplicateIds,
  hashPhotoBytes,
} from "../lib/field/dedupe.ts";
import { clientKeyMigrationSql } from "../lib/field/schema.ts";
import { cleanClientKey } from "../lib/field/validate.ts";
import type { FieldEntry } from "../lib/field/types.ts";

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
    photos: [{ id: "photo-a", url: "/violations/field/photos/photo-a", contentType: "image/jpeg", byteSize: 1200 }],
    ...overrides,
  };
}

test("export keeps the earliest copy of a repeated observation", () => {
  const first = entry();
  const second = entry({
    id: "22222222-2222-2222-2222-222222222222",
    createdAt: "2026-12-30T15:00:01.500Z",
    photos: [{ id: "photo-b", url: "/violations/field/photos/photo-b", contentType: "image/jpeg", byteSize: 1200 }],
  });
  const kept = dedupeFieldEntries([second, first]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0]?.id, first.id);
});

test("a later save outside the short window stays a separate observation", () => {
  const first = entry();
  const later = entry({
    id: "33333333-3333-3333-3333-333333333333",
    createdAt: new Date(Date.parse(first.createdAt) + DUPLICATE_WINDOW_MS + 1).toISOString(),
  });
  assert.equal(dedupeFieldEntries([first, later]).length, 2);
});

test("different photo content is not treated as a duplicate", () => {
  const first = entry();
  const other = entry({
    id: "44444444-4444-4444-4444-444444444444",
    createdAt: "2026-12-30T15:00:01.000Z",
    photos: [{ id: "photo-c", url: "/violations/field/photos/photo-c", contentType: "image/jpeg", byteSize: 1800 }],
  });
  assert.equal(dedupeFieldEntries([first, other]).length, 2);
  const hashed = dedupeFieldEntries([first, other], new Map([
    [first.id, [{ contentHash: hashPhotoBytes(Uint8Array.from([1, 2, 3])) }]],
    [other.id, [{ contentHash: hashPhotoBytes(Uint8Array.from([9, 9, 9])) }]],
  ]));
  assert.equal(hashed.length, 2);
});

test("a sent duplicate marks the kept observation as sent", () => {
  const first = entry();
  const sent = entry({
    id: "55555555-5555-5555-5555-555555555555",
    createdAt: "2026-12-30T15:00:01.000Z",
    reportStatus: "sent",
    sentAt: "2026-12-30T16:00:00.000Z",
  });
  const kept = dedupeFieldEntries([first, sent]);
  assert.equal(kept[0]?.id, first.id);
  assert.equal(kept[0]?.reportStatus, "sent");
  assert.deepEqual(expandDuplicateIds([first, sent], [first.id]).sort(), [first.id, sent.id].sort());
});

test("client key migration stays safe when older rows have no key", () => {
  const sql = clientKeyMigrationSql(["id", "note"]);
  assert.match(sql, /ADD COLUMN client_key TEXT/);
  assert.match(sql, /WHERE client_key IS NOT NULL AND client_key != ''/);
  assert.doesNotMatch(sql, /DELETE|UPDATE|DROP TABLE/i);
  const file = readFileSync("migrations/0003_client_key.sql", "utf8");
  assert.match(file, /client_key/);
  assert.doesNotMatch(file, /DELETE FROM|DROP TABLE/i);
  const again = clientKeyMigrationSql(["id", "client_key"]);
  assert.doesNotMatch(again, /ADD COLUMN/);
  assert.equal(cleanClientKey("AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE"), "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(cleanClientKey(""), null);
});
