"use client";

import { useMemo, useState } from "react";
import { compareAddresses } from "../../lib/field/address-sort";
import {
  easternDay,
  filterExportEntries,
  sentryMailto,
  type ExportPlan,
  type ExportStatusFilter,
  type SentryExportFilter,
} from "../../lib/field/sentry-export";
import type { FieldEntry } from "../../lib/field/types";
import { buildClientExport, fetchExportPlan, shareExportFile } from "./field/sentry-download";
import type { Home } from "./types";

function todayEastern(): string {
  return easternDay(new Date().toISOString());
}

export function SentryExport({
  homes,
  entries,
  busy,
  onClose,
  onMarkSent,
}: {
  homes: Home[];
  entries: FieldEntry[];
  busy: boolean;
  onClose: () => void;
  onMarkSent: (ids: string[]) => Promise<boolean>;
}) {
  const [status, setStatus] = useState<ExportStatusFilter>("pending");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [homeIds, setHomeIds] = useState<string[]>([]);
  const [homeQuery, setHomeQuery] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [planNote, setPlanNote] = useState<string | null>(null);
  const [splitPlan, setSplitPlan] = useState<ExportPlan | null>(null);
  const [pendingMark, setPendingMark] = useState<string[] | null>(null);
  const [emailHomeId, setEmailHomeId] = useState("");
  const [sentryEmail, setSentryEmail] = useState("");

  const filter: SentryExportFilter = useMemo(
    () => ({
      status,
      from: from || undefined,
      to: to || undefined,
      homeIds: homeIds.length ? homeIds : undefined,
    }),
    [status, from, to, homeIds],
  );

  const matched = useMemo(() => filterExportEntries(entries, filter), [entries, filter]);
  const homesWithNotes = useMemo(() => {
    const ids = new Set(filterExportEntries(entries, { ...filter, homeIds: undefined }).map((entry) => entry.homeId));
    return homes
      .filter((home) => ids.has(home.id))
      .sort((a, b) => compareAddresses(a.address, b.address));
  }, [homes, entries, filter]);
  const visibleHomes = homesWithNotes.filter((home) =>
    home.address.toLowerCase().includes(homeQuery.trim().toLowerCase()),
  );
  const addressCount = new Set(matched.map((entry) => entry.homeId)).size;
  const emailHome = homesWithNotes.find((home) => home.id === emailHomeId) ?? homesWithNotes[0];

  function toggleHome(id: string) {
    setHomeIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  async function download(mode: "combined" | "per-address", part?: number) {
    setWorking(true);
    setError(null);
    setPlanNote(null);
    try {
      const plan = await fetchExportPlan(filter);
      if (plan.observationCount === 0) throw new Error("No observations match this selection.");
      if (mode === "combined" && plan.tooLarge && !part) {
        setSplitPlan(plan);
        setPlanNote(
          `This combined report is about ${Math.ceil(plan.estimatedBytes / (1024 * 1024))} MB. Download it in ${plan.parts.length} parts so it stays emailable.`,
        );
        return;
      }
      setSplitPlan(null);
      const built = await buildClientExport({ entries, filter, mode, part });
      await shareExportFile(built.filename, built.blob);
      const unsent = built.entryIds.filter((id) => {
        const entry = entries.find((item) => item.id === id);
        return !entry || entry.reportStatus !== "sent";
      });
      setPendingMark(unsent.length ? unsent : null);
      setPlanNote(
        mode === "per-address"
          ? "Saved a ZIP with one Word file per address. Each file can be forwarded as-is."
          : "Saved the combined Word report for Sentry Management.",
      );
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Could not export.");
    } finally {
      setWorking(false);
    }
  }

  async function downloadPart(part: number) {
    await download("combined", part);
  }

  function openMail() {
    if (!emailHome) return;
    const notes = matched
      .filter((entry) => entry.homeId === emailHome.id)
      .map((entry) => {
        const day = easternDay(entry.createdAt);
        const note = entry.note.trim() || "No additional note.";
        return `${day}: ${note}`;
      });
    window.location.href = sentryMailto({
      to: sentryEmail,
      address: emailHome.address,
      notes,
    });
  }

  return (
    <section className="chrome-sheet sentry-export" aria-label="Export for Sentry">
      <div className="sheet-title">
        <h2>Export for Sentry</h2>
        <button type="button" className="close-button" aria-label="Close export" onClick={onClose}>
          ×
        </button>
      </div>
      <p className="sources">
        Defaults to observations not yet marked sent. Photos are resized for email and originals stay unchanged.
        Downloading does not mark anything sent.
      </p>

      <div className="chip-row" role="toolbar" aria-label="Which observations">
        <button type="button" className="chip" aria-pressed={status === "pending"} onClick={() => setStatus("pending")}>
          Not sent
        </button>
        <button type="button" className="chip" aria-pressed={status === "all"} onClick={() => setStatus("all")}>
          All
        </button>
      </div>

      <div className="export-dates">
        <label>
          From
          <input type="date" value={from} max={to || todayEastern()} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>
          To
          <input type="date" value={to} min={from || undefined} max={todayEastern()} onChange={(event) => setTo(event.target.value)} />
        </label>
      </div>

      <p className="sources">
        {matched.length} observation{matched.length === 1 ? "" : "s"} at {addressCount} address
        {addressCount === 1 ? "" : "es"}
        {homeIds.length ? " in the selected homes" : ""}.
      </p>

      <label className="field-label" htmlFor="export-home-search">
        Homes
      </label>
      <input
        id="export-home-search"
        type="search"
        placeholder="Find a home, or leave all selected"
        value={homeQuery}
        onChange={(event) => setHomeQuery(event.target.value)}
      />
      <div className="export-homes">
        <button type="button" className="tool-button" onClick={() => setHomeIds([])}>
          All homes
        </button>
        {visibleHomes.map((home) => (
          <label key={home.id} className="queue-row">
            <input type="checkbox" checked={homeIds.includes(home.id)} onChange={() => toggleHome(home.id)} />
            <span>
              <strong>{home.address}</strong>
            </span>
          </label>
        ))}
      </div>

      <div className="export-row">
        <button
          type="button"
          className="tool-button"
          disabled={busy || working || matched.length === 0}
          onClick={() => void download("combined")}
        >
          Combined Word report
        </button>
        <button
          type="button"
          className="tool-button"
          disabled={busy || working || matched.length === 0}
          onClick={() => void download("per-address")}
        >
          One Word file per address
        </button>
      </div>

      {splitPlan && splitPlan.parts.length > 1 && (
        <div className="export-row">
          {splitPlan.parts.map((part) => (
            <button
              key={part.part}
              type="button"
              className="tool-button"
              disabled={working}
              onClick={() => void downloadPart(part.part)}
            >
              Combined part {part.part}
            </button>
          ))}
        </div>
      )}

      {pendingMark && (
        <div className="export-mark">
          <p>Mark these {pendingMark.length} observations as sent to Sentry?</p>
          <div className="export-row">
            <button
              type="button"
              className="tool-button"
              disabled={busy || working}
              onClick={() => {
                void onMarkSent(pendingMark).then((ok) => {
                  if (!ok) return;
                  setPendingMark(null);
                  setPlanNote("Marked as sent to Sentry.");
                });
              }}
            >
              Mark these as sent to Sentry
            </button>
            <button type="button" className="tool-button" onClick={() => setPendingMark(null)}>
              Not yet
            </button>
          </div>
        </div>
      )}

      <h3>Email one address</h3>
      <p className="sources">Opens a draft only. Attach the Word file for that home so the photos go with it.</p>
      <label className="field-label" htmlFor="export-email-home">
        Address
      </label>
      <select
        id="export-email-home"
        className="export-select"
        value={emailHome?.id ?? ""}
        onChange={(event) => setEmailHomeId(event.target.value)}
      >
        {homesWithNotes.map((home) => (
          <option key={home.id} value={home.id}>
            {home.address}
          </option>
        ))}
      </select>
      <label className="field-label" htmlFor="export-email-to">
        Sentry email (optional)
      </label>
      <input
        id="export-email-to"
        type="email"
        inputMode="email"
        autoComplete="email"
        placeholder="Leave blank to choose in Mail"
        value={sentryEmail}
        onChange={(event) => setSentryEmail(event.target.value)}
      />
      <div className="export-row">
        <button type="button" className="tool-button" disabled={!emailHome} onClick={openMail}>
          Email to Sentry
        </button>
      </div>

      {planNote && <p className="field-line">{planNote}</p>}
      {error && <p className="form-error">{error}</p>}
      {working && <p className="sources">Preparing the export…</p>}
    </section>
  );
}
