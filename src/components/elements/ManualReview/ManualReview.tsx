import React, { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "react-toastify"
import { Button, pm } from "../../ui"
import { reciterConfig } from "../../../../config/local"
import ManualEntryDialog from "../CurateIndividual/ManualEntryDialog"
import { manualDateText } from "../../../utils/manualEntry"

// Manual entries: the hand-entered records no curator has verified yet (To review), or every one
// of them (All, where a verified entry can be put back in the queue), with
// what the server found (already in the person's record, formatting issues). Verify takes it off
// the queue; Same as PMID keeps the PubMed record instead; Edit and Remove are the usual ones.

const headers = { Accept: "application/json", "Content-Type": "application/json", Authorization: reciterConfig.backendApiKey }
const call = async (url: string, body?: any, method = body ? "POST" : "GET") => {
  const r = await fetch(url, { credentials: "same-origin", method, headers, body: body ? JSON.stringify(body) : undefined })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(typeof json?.message === "string" ? json.message : `Request failed (${r.status})`)
  return json
}

const chip = (tone: "warn" | "info" | "ok"): React.CSSProperties => ({
  display: "inline-block", fontSize: 12, padding: "2px 8px", borderRadius: 10, marginRight: 6, marginBottom: 4,
  background: tone === "warn" ? "#fff4e0" : tone === "ok" ? "#e8f4ea" : "#eef2f7",
  color: tone === "warn" ? "#8a5300" : tone === "ok" ? "#1e5b2c" : pm.slate,
})
const cell: React.CSSProperties = { padding: "12px 10px", borderBottom: `1px solid ${pm.border}`, verticalAlign: "top" }
const muted: React.CSSProperties = { color: pm.mutedForeground, fontSize: 13 }

type Row = { record: any; personName: string | null; verifiedBy: string | null; verifiedAt: string | null; matches: any[]; lint: { field: string; text: string }[]; medline: { status: string; url: string | null } | null }

// Drew Wright's two checks: a MEDLINE journal or NIH funding means the article reaches PubMed by
// itself (NIH-funded ones through PubMed Central), so it needs no hand entry.
const MEDLINE_TEXT: Record<string, string> = { indexed: "MEDLINE journal", "not-indexed": "Not in MEDLINE", unknown: "MEDLINE: check" }
const pubmedRoute = (row: Row) => (
  <>
    {row.medline && (
      <div>
        <span style={chip(row.medline.status === "indexed" ? "warn" : "info")}
          title={row.medline.status === "unknown" ? "No single NLM Catalog journal matches this name" : "Current indexing status in the NLM Catalog"}>
          {row.medline.url ? <a href={row.medline.url} target="_blank" rel="noreferrer" style={{ color: "inherit" }}>{MEDLINE_TEXT[row.medline.status]} ↗</a> : MEDLINE_TEXT[row.medline.status]}
        </span>
      </div>
    )}
    {row.record.fields?.nihFunded && <span style={chip("warn")} title="NIH-funded articles reach PubMed through PubMed Central">NIH-funded</span>}
    {!row.medline && !row.record.fields?.nihFunded && <span style={muted}>—</span>}
  </>
)

const pmidOf = (m: any): number | null => (/^\d+$/.test(String(m.matchedId ?? m.pmid ?? "")) ? Number(m.matchedId ?? m.pmid) : null)

export default function ManualReview() {
  const [view, setView] = useState<"review" | "all">("review")
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<number | null>(null)
  const [found, setFound] = useState<Record<number, any[] | "loading">>({})
  const [editing, setEditing] = useState<Row | null>(null)

  const loadNo = useRef(0)
  const load = useCallback(async () => {
    const n = ++loadNo.current // a slower answer for the other tab must not replace this one
    try {
      setError(null)
      const r = await call(`/api/db/external/manual-review?view=${view}`)
      if (n === loadNo.current) setRows(r.rows || [])
    } catch (e: any) { if (n === loadNo.current) setError(e.message) }
  }, [view])
  useEffect(() => { setRows(null); load() }, [load])

  const act = async (row: Row, label: string, fn: () => Promise<any>) => {
    setBusy(row.record.id)
    try {
      await fn()
      toast.success(`${label}: “${row.record.title}”`)
      setRows((rs) => (rs || []).filter((r) => r.record.id !== row.record.id))
    } catch (e: any) {
      toast.error(e.message)
    } finally { setBusy(null) }
  }
  const verify = async (row: Row, verified = true) => {
    const post = () => call("/api/db/external/manual-review/verify", { ids: [row.record.id], verified })
    if (view === "review") return act(row, "Verified", post)
    // In All the row stays, with its new state.
    setBusy(row.record.id)
    try {
      const r = await post()
      toast.success(`${verified ? "Verified" : "Back in the review queue"}: “${row.record.title}”`)
      setRows((rs) => (rs || []).map((x) => x.record.id === row.record.id
        ? { ...x, verifiedBy: r.verifiedBy ?? null, verifiedAt: verified ? new Date().toISOString() : null } : x))
    } catch (e: any) { toast.error(e.message) } finally { setBusy(null) }
  }
  const remove = (row: Row) => act(row, "Removed", () => call("/api/db/external/transition", { ids: [row.record.id], to: "REMOVED", note: "Removed in Manual entries review" }))
  const keepPmid = (row: Row, pmid: number) => act(row, `Kept PMID ${pmid}`, () =>
    call("/api/db/external/merge", { dropIds: [row.record.id], keepPmid: pmid, note: `Manual entry duplicates PMID ${pmid} (Manual entries review)` }))
  const keepRecord = (row: Row, m: any) => act(row, "Merged into the other entry", () =>
    call("/api/db/external/merge", { dropIds: [row.record.id], keepId: m.recordId, note: `Manual entry duplicates ${m.matchedId} (Manual entries review)` }))
  const findMatches = async (row: Row) => {
    const id = row.record.id
    setFound((f) => ({ ...f, [id]: "loading" }))
    try { const r = await call("/api/db/external/manual-review/matches", { id }); setFound((f) => ({ ...f, [id]: r.matches || [] })) }
    catch (e: any) { toast.error(e.message); setFound((f) => { const { [id]: _, ...rest } = f; return rest }) }
  }

  const matchLine = (row: Row, m: any, i: number) => {
    const pmid = pmidOf(m)
    return (
      <div key={i} style={{ fontSize: 13, margin: "4px 0" }}>
        <span style={chip(m.accepted ? "ok" : "info")}>{m.source || (m.accepted ? "In record" : "PubMed candidate")}</span>
        {pmid ? `PMID ${pmid}: ` : m.doi ? `${m.doi}: ` : ""}{m.title}{m.pubYear || m.pubDate ? ` (${m.pubYear || String(m.pubDate).slice(0, 4)})` : ""}
        {pmid && m.accepted && (
          <Button size="sm" variant="ghost" disabled={busy === row.record.id} onClick={() => keepPmid(row, pmid)} sx={{ ml: 1 }}>
            Same as PMID {pmid}
          </Button>
        )}
        {!pmid && m.recordId && /_EXTERNAL$/.test(String(m.type)) && (
          <Button size="sm" variant="ghost" disabled={busy === row.record.id} onClick={() => keepRecord(row, m)} sx={{ ml: 1 }}>
            Keep the other entry
          </Button>
        )}
        {pmid && !m.accepted && (
          <a href={`/curate/${encodeURIComponent(row.record.uid)}`} target="_blank" rel="noreferrer" style={{ marginLeft: 8 }}>Accept in Curate ↗</a>
        )}
      </div>
    )
  }

  return (
    <div style={{ padding: "24px 32px", maxWidth: 1200 }}>
      <h1 style={{ fontSize: 24, margin: "0 0 4px" }}>Manual entries</h1>
      <p style={{ ...muted, margin: "0 0 20px" }}>
        Publications someone typed in by hand. Verify the ones that are fine; if a match is already in the person’s
        record, keep that one instead. All also shows the verified ones, so you can revisit them.
      </p>
      <div style={{ display: "flex", gap: 8, marginBottom: 12 }}>
        <Button size="sm" variant={view === "review" ? "primary" : undefined} aria-pressed={view === "review"} onClick={() => setView("review")}>To review</Button>
        <Button size="sm" variant={view === "all" ? "primary" : undefined} aria-pressed={view === "all"} onClick={() => setView("all")}>All</Button>
      </div>
      {error && <p style={{ color: pm.red }}>{error}</p>}
      {!rows && !error && <p style={muted}>Loading…</p>}
      {rows && rows.length === 0 && <p style={muted}>{view === "all" ? "No publications have been entered by hand." : "Nothing to review."}</p>}
      {rows && rows.length > 0 && (
        <>
          <p style={muted}>{view === "all" ? `${rows.length} entered by hand, ${rows.filter((r) => !r.verifiedAt).length} to review` : `${rows.length} to review`}</p>
          <table style={{ width: "100%", borderCollapse: "collapse", background: pm.surface }}>
            <thead>
              <tr style={{ textAlign: "left", fontSize: 13, color: pm.mutedForeground }}>
                <th style={cell}>Person</th><th style={cell}>Publication</th><th style={cell}>MEDLINE / NIH</th><th style={cell}>Flags</th><th style={cell}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const r = row.record
                const f = found[r.id]
                return (
                  <tr key={r.id}>
                    <td style={{ ...cell, width: 170 }}>
                      <a href={`/curate/${encodeURIComponent(r.uid)}`} target="_blank" rel="noreferrer">{row.personName || r.uid}</a>
                      <div style={muted}>{r.uid}</div>
                      <div style={muted}>Added {String(r.dateAdded || "").slice(0, 10)}{r.addedBy && r.addedBy !== r.uid ? ` by ${r.addedBy}` : ""}</div>
                    </td>
                    <td style={cell}>
                      <div style={{ fontWeight: 600 }}>{r.title}</div>
                      <div style={muted}>{(r.authors || []).join(", ")}</div>
                      <div style={muted}>
                        {[r.pubType, r.journalOrVenue, manualDateText(r.pubDate), r.volume && `vol. ${r.volume}`, r.pages].filter(Boolean).join(" · ")}
                      </div>
                      {r.doi && <div style={muted}>DOI {r.doi}</div>}
                    </td>
                    <td style={{ ...cell, width: 140 }}>{pubmedRoute(row)}</td>
                    <td style={{ ...cell, width: 360 }}>
                      {row.lint.map((l, i) => <span key={i} style={chip("warn")}>{l.text}</span>)}
                      {row.matches.map((m, i) => matchLine(row, m, i))}
                      {f === "loading" && <div style={muted}>Searching Crossref and OpenAlex…</div>}
                      {Array.isArray(f) && (f.length ? f.map((m, i) => matchLine(row, m, 100 + i)) : <div style={muted}>No matches in Crossref or OpenAlex.</div>)}
                      {!row.lint.length && !row.matches.length && !Array.isArray(f) && <span style={chip("ok")}>No issues found</span>}
                    </td>
                    <td style={{ ...cell, width: 150, whiteSpace: "nowrap" }}>
                      <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                        {row.verifiedAt ? (
                          <>
                            <div style={{ ...muted, whiteSpace: "normal" }}>Verified {String(row.verifiedAt).slice(0, 10)}{row.verifiedBy ? ` by ${row.verifiedBy}` : ""}</div>
                            <Button size="sm" disabled={busy === r.id} onClick={() => verify(row, false)}>Review again</Button>
                          </>
                        ) : (
                          <Button size="sm" variant="primary" disabled={busy === r.id} onClick={() => verify(row)}>Verify</Button>
                        )}
                        <Button size="sm" disabled={busy === r.id} onClick={() => setEditing(row)}>Edit</Button>
                        <Button size="sm" disabled={busy === r.id || f === "loading"} onClick={() => findMatches(row)}>Find matches</Button>
                        <Button size="sm" variant="danger" disabled={busy === r.id} onClick={() => remove(row)}>Remove</Button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}
      {editing && (
        <ManualEntryDialog
          open
          onClose={() => setEditing(null)}
          mode={{ kind: "edit", record: editing.record }}
          uid={editing.record.uid}
          fullName={editing.personName || editing.record.uid}
          onSaved={() => { setEditing(null); load() }}
          getPmidStatus={() => null}
          onAddViaPubMed={() => window.open(`/curate/${encodeURIComponent(editing.record.uid)}`, "_blank")}
          onOpenSuggested={() => undefined}
        />
      )}
    </div>
  )
}
