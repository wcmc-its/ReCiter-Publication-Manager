import React, { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { toast } from "react-toastify"
import { Button, pm } from "../../ui"
import { reciterConfig } from "../../../../config/local"

// All manually added publications: every ACCEPTED external record (Scopus / OpenAlex from
// /authorships, Add search, hand-entered), with likely-duplicate "check" flags. Flagged rows come
// first. "Looks fine" marks a row as checked, which takes it out of Flagged; rows link to
// /curate/<uid>, where a duplicate can be removed.

const headers = { Accept: "application/json", Authorization: reciterConfig.backendApiKey }

const cell: React.CSSProperties = { padding: "10px", borderBottom: `1px solid ${pm.border}`, verticalAlign: "top", fontSize: 14 }
const muted: React.CSSProperties = { color: pm.mutedForeground, fontSize: 13 }
const chip: React.CSSProperties = {
  display: "inline-block", fontSize: 12, padding: "2px 8px", borderRadius: 10, marginRight: 6, marginBottom: 4,
  background: "#fff4e0", color: "#8a5300",
}

const METHOD: Record<string, string> = {
  "scopus-authorships-tab": "Scopus, from Authorships",
  "openalex-authorships-tab": "OpenAlex, from Authorships",
  "dropdown-search": "Add search",
  "manual-entry": "Entered by hand",
}
const methodText = (r: any) => METHOD[r.method] || [r.source, r.method].filter(Boolean).join(", ")

type Row = {
  id: number; uid: string; personName: string | null; source: string; method: string | null
  addedBy: string | null; addedAt: string | null; confirmedBy: string | null; confirmedAt: string | null
  pubType: string | null; year: string | null; title: string | null; venue: string | null; doi: string | null
  pmid: number | null; scopusEid: string | null; openalexId: string | null; check: string[]
  checkedBy: string | null; checkedAt: string | null
}

const CSV_COLS: [string, (r: Row) => any][] = [
  ["check", (r) => r.check.join("; ")], ["id", (r) => r.id], ["uid", (r) => r.uid], ["person", (r) => r.personName],
  ["source", (r) => r.source], ["method", (r) => r.method], ["added_by", (r) => r.addedBy], ["added_on", (r) => String(r.addedAt || "").slice(0, 10)],
  ["confirmed_by", (r) => r.confirmedBy], ["confirmed_on", (r) => String(r.confirmedAt || "").slice(0, 10)], ["pub_type", (r) => r.pubType],
  ["year", (r) => r.year], ["title", (r) => r.title], ["venue", (r) => r.venue], ["doi", (r) => r.doi], ["pmid", (r) => r.pmid],
  ["scopus_eid", (r) => r.scopusEid], ["openalex_id", (r) => r.openalexId],
  ["checked_by", (r) => r.checkedBy], ["checked_on", (r) => String(r.checkedAt || "").slice(0, 10)],
]
const csvCell = (v: any) => { const s = v == null ? "" : String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }

function downloadCsv(rows: Row[]) {
  const text = [CSV_COLS.map((c) => c[0]).join(","), ...rows.map((r) => CSV_COLS.map(([, f]) => csvCell(f(r))).join(","))].join("\r\n")
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }))
  const a = document.createElement("a")
  a.href = url
  a.download = `manually_added_publications_${new Date().toISOString().slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

export default function ManuallyAdded() {
  const [view, setView] = useState<"flagged" | "all">("flagged")
  const [uidInput, setUidInput] = useState("")
  const [uid, setUid] = useState("")
  const [data, setData] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<number | null>(null)

  const load = useCallback(async () => {
    setData(null); setError(null)
    try {
      const qs = new URLSearchParams({ view, ...(uid ? { uid } : {}) })
      const r = await fetch(`/api/db/external/manual-review/all?${qs}`, { credentials: "same-origin", headers })
      const json = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof json?.message === "string" ? json.message : `Request failed (${r.status})`)
      setData(json)
    } catch (e: any) { setError(e.message) }
  }, [view, uid])
  useEffect(() => { load() }, [load])

  // The row stays on screen, marked as checked, so Undo is right there until the next load.
  const setChecked = async (row: Row, verified: boolean) => {
    setBusy(row.id)
    try {
      const r = await fetch("/api/db/external/manual-review/verify", {
        credentials: "same-origin", method: "POST", headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [row.id], verified }),
      })
      const json = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof json?.message === "string" ? json.message : `Request failed (${r.status})`)
      setData((d: any) => d && ({ ...d, rows: d.rows.map((x: Row) => x.id === row.id
        ? { ...x, checkedBy: json.verifiedBy ?? null, checkedAt: verified ? new Date().toISOString() : null } : x) }))
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }

  const rows: Row[] = data?.rows || []
  const t = data?.totals

  return (
    <div style={{ padding: "24px 32px", maxWidth: 1300 }}>
      <h1 style={{ fontSize: 24, margin: "0 0 4px" }}>Publications from outside PubMed</h1>
      <p style={{ ...muted, margin: "0 0 4px" }}>
        Every confirmed publication that came from outside PubMed: Scopus or OpenAlex from Authorships, Add search
        (Crossref, OpenAlex) and hand entry. “Check” marks a likely duplicate: the same DOI as an accepted PubMed paper,
        or the same title and year as another of the person’s publications. Title matches are often fine (separate
        issues of a recurring column, a preprint and its published version), so look before removing anything.
        “Looks fine” records that you checked a publication and takes it out of Flagged.
      </p>
      <p style={{ ...muted, margin: "0 0 16px" }}>
        <Link href="/authorships/manual-entries">← Manual entries to review</Link>
      </p>

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <Button size="sm" variant={view === "flagged" ? "primary" : undefined} onClick={() => setView("flagged")}>Flagged</Button>
        <Button size="sm" variant={view === "all" ? "primary" : undefined} onClick={() => setView("all")}>All</Button>
        <form onSubmit={(e) => { e.preventDefault(); setUid(uidInput.trim()) }} style={{ display: "flex", gap: 6, marginLeft: 12 }}>
          <input value={uidInput} onChange={(e) => setUidInput(e.target.value)} placeholder="Person ID (e.g. abc2001)" aria-label="Person ID"
            style={{ padding: "4px 8px", border: `1px solid ${pm.border}`, borderRadius: 6, fontSize: 14 }} />
          <Button size="sm" type="submit">Filter</Button>
          {uid && <Button size="sm" variant="ghost" onClick={() => { setUid(""); setUidInput("") }}>Clear</Button>}
        </form>
        <span style={{ flex: 1 }} />
        <Button size="sm" disabled={!rows.length} onClick={() => downloadCsv(rows)}>Download CSV</Button>
      </div>

      {error && <p style={{ color: pm.red }}>{error}</p>}
      {!data && !error && <p style={muted}>Loading…</p>}
      {t && (
        <p style={muted}>
          {t.records.toLocaleString()} records for {t.people.toLocaleString()} people, {t.flagged.toLocaleString()} flagged.
          {" "}Showing {rows.length.toLocaleString()}{uid ? ` for ${uid}` : ""}{data.limited ? " (the most recent; filter by person to see theirs)" : ""}.
          {" "}{data.flagsAsOf ? `Flags as of ${new Date(data.flagsAsOf).toLocaleString()} (computed nightly).` : "Flags not computed yet (ReCiterDB nightly)."}
        </p>
      )}
      {data && rows.length === 0 && <p style={muted}>Nothing to show.</p>}
      {rows.length > 0 && (
        <table style={{ width: "100%", borderCollapse: "collapse", background: pm.surface }}>
          <thead>
            <tr style={{ textAlign: "left", fontSize: 13, color: pm.mutedForeground }}>
              <th style={cell}>Check</th><th style={cell}>Person</th><th style={cell}>Publication</th><th style={cell}>Source</th><th style={cell}>Added</th><th style={cell}></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td style={{ ...cell, width: 240 }}>{r.check.map((c, i) => <span key={i} style={chip}>{c}</span>)}</td>
                <td style={{ ...cell, width: 170 }}>
                  <a href={`/curate/${encodeURIComponent(r.uid)}`} target="_blank" rel="noreferrer">{r.personName || r.uid}</a>
                  <div style={muted}>{r.uid}</div>
                </td>
                <td style={cell}>
                  <div style={{ fontWeight: 600 }}>{r.title || "(no title)"}</div>
                  <div style={muted}>{[r.pubType, r.venue, r.year].filter(Boolean).join(" · ")}</div>
                  {r.doi && <div style={muted}>DOI {r.doi}</div>}
                </td>
                <td style={{ ...cell, width: 170 }}>{methodText(r)}</td>
                <td style={{ ...cell, width: 150 }}>
                  {String(r.addedAt || "").slice(0, 10)}{r.addedBy ? ` by ${r.addedBy}` : ""}
                  {r.confirmedBy && r.confirmedBy !== r.addedBy && <div style={muted}>confirmed by {r.confirmedBy}</div>}
                </td>
                <td style={{ ...cell, width: 130 }}>
                  {r.checkedAt ? (
                    <>
                      <div style={muted}>Checked {String(r.checkedAt).slice(0, 10)}{r.checkedBy ? ` by ${r.checkedBy}` : ""}</div>
                      <Button size="sm" variant="ghost" disabled={busy === r.id} onClick={() => setChecked(r, false)}>Undo</Button>
                    </>
                  ) : (
                    <Button size="sm" disabled={busy === r.id} onClick={() => setChecked(r, true)}>Looks fine</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}
