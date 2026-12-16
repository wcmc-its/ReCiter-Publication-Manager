import React, { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "react-toastify"
import { Button } from "../../ui"
import { reciterConfig } from "../../../../config/local"
import { sanitizeInlineHtml } from "../../../utils/htmlText"
import { showUndoToast } from "../ToastHost/ToastHost"
import { differentPairs, mergeSteps, type DupCopy, type DupWork } from "../../../lib/acceptedDuplicates"

// Duplicate records > Already accepted. One row per work: its copies side by side, and everyone
// who holds more than one of them. One answer covers all of those people.

const headers = { Accept: "application/json", "Content-Type": "application/json", Authorization: reciterConfig.backendApiKey }
const call = async (url: string, method = "GET", body?: any) => {
  const r = await fetch(url, { credentials: "same-origin", method, headers, body: body ? JSON.stringify(body) : undefined })
  const json = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(typeof json?.message === "string" ? json.message : `Request failed (${r.status})`)
  return json
}
const SOURCE: Record<string, string> = { PUBMED: "PubMed", SCOPUS: "Scopus", OPENALEX: "OpenAlex", CROSSREF: "Crossref", WOS: "Web of Science", MANUAL: "Manual entry" }
const PEOPLE_SHOWN = 6
const muted: React.CSSProperties = { color: "var(--pm-muted-foreground)" }
const badge: React.CSSProperties = { height: 20, padding: "0 6px", display: "inline-flex", alignItems: "center", borderRadius: 4, background: "var(--pm-slate-tint)", color: "var(--pm-slate)", fontSize: 11, fontWeight: 600, flexShrink: 0 }
const center: React.CSSProperties = { padding: "40px 24px", textAlign: "center", fontSize: 13.5, ...muted }
const people = (n: number) => `${n} ${n === 1 ? "person" : "people"}`

const Copy = ({ copy: c, holders, total, disabled, onKeep }: { copy: DupCopy; holders: number; total: number; disabled: boolean; onKeep: (() => void) | null }) => (
  <div style={{ padding: "10px 12px", borderRadius: 8, border: "1px solid var(--pm-border)", background: "var(--pm-page)", display: "flex", flexDirection: "column", gap: 4, fontSize: 12.5, minWidth: 0 }}>
    <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
      <span style={badge}>{SOURCE[c.source] || c.source}</span>
      {c.preprint && <span style={{ ...badge, background: "#fff4e0", color: "#8a5300" }}>Preprint</span>}
      {c.pmid && <a href={`https://pubmed.ncbi.nlm.nih.gov/${c.pmid}/`} target="_blank" rel="noreferrer" style={{ color: "var(--pm-slate)" }}>PMID {c.pmid}</a>}
    </div>
    <span>{[c.venue, c.year].filter(Boolean).join(" · ") || "No venue recorded"}</span>
    {c.doi
      ? <a href={`https://doi.org/${encodeURI(c.doi)}`} target="_blank" rel="noreferrer" style={{ color: "var(--pm-slate)", overflowWrap: "anywhere" }}>{c.doi}</a>
      : <span style={muted}>No DOI</span>}
    <span style={muted}>{holders === total ? (total === 1 ? "In their record" : `In the record of all ${total}`) : `In the record of ${holders} of ${total}`}</span>
    {onKeep && <div style={{ marginTop: 4 }}><Button size="sm" variant="secondary" disabled={disabled} onClick={onKeep}>Keep this one</Button></div>}
  </div>
)

export default function AcceptedDuplicates() {
  const [works, setWorks] = useState<DupWork[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const load = useCallback(async () => {
    try {
      const r = await call("/api/db/external/accepted-duplicates")
      if (alive.current) { setWorks(r.works || []); setError(null) }
    } catch (e: any) { if (alive.current) setError(e.message) }
  }, [])
  useEffect(() => { load() }, [load])

  // One request per person, in order. A failure part way keeps what was done (and its Undo), says
  // so, and the reload shows what is left.
  const answer = async (work: DupWork, done: string, steps: (() => Promise<any>)[], undo: (n: number) => Promise<any>) => {
    setBusy(work.workKey)
    let n = 0
    try {
      for (const step of steps) { await step(); n++ }
    } catch (e: any) { toast.error(n ? `Stopped after ${n} of ${steps.length}: ${e.message}` : e.message) }
    if (n) {
      showUndoToast(`${done}: “${(work.title || "").replace(/<[^>]*>/g, "")}”`, async () => {
        try { await undo(n) } catch (e: any) { toast.error(`Undo failed: ${e.message}`) }
        load()
      }, { autoClose: 10000 })
    }
    await load()
    if (alive.current) setBusy(null)
  }
  const keep = (work: DupWork, copy: DupCopy) => {
    const steps = mergeSteps(work, copy.key)
    const label = copy.pmid ? `PMID ${copy.pmid}` : `${SOURCE[copy.source] || copy.source} ${copy.doi || "record"}`
    answer(work, `Merged for ${people(steps.length)}`,
      steps.map(({ uid: _uid, ...body }) => () => call("/api/db/external/merge", "POST", { ...body, note: `Duplicate of ${label} (Duplicate records)` })),
      (n) => call("/api/db/external/undo", "POST", { ids: steps.slice(0, n).flatMap((s) => s.dropIds) }))
  }
  const different = (work: DupWork) => {
    const pairs = differentPairs(work).map((p) => ({ ...p, scope: "global" }))
    answer(work, "Marked as different papers",
      pairs.map((p) => () => call("/api/db/external/dup-verdict", "POST", p)),
      async (n) => { for (const p of pairs.slice(0, n)) await call("/api/db/external/dup-verdict", "DELETE", p) })
  }

  if (error) return (
    <div role="alert" style={center}>
      <div style={{ marginBottom: 12 }}>Couldn’t load these duplicates: {error}</div>
      <Button variant="secondary" onClick={() => { setError(null); setWorks(null); load() }}>Retry</Button>
    </div>
  )
  if (!works) return <div role="status" style={center}>Loading accepted duplicates…</div>
  if (!works.length) return <div style={center}>No accepted publications look like duplicates.</div>
  return (
    <div data-accepted-dups>
      <p style={{ ...muted, fontSize: 12.5, margin: 0, padding: "10px 16px", borderBottom: "1px solid var(--pm-border)" }}>
        {works.length.toLocaleString()} {works.length === 1 ? "publication" : "publications"} to check: same title and year, different DOI. Keeping one merges the
        others into it, for everyone who has both. New ones are found nightly.
      </p>
      {works.map((w) => (
        <div key={w.workKey} data-dup-work={w.workKey} style={{ padding: "14px 16px", borderBottom: "1px solid var(--pm-border)", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", gap: 16, alignItems: "flex-start", flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 360px", minWidth: 0, display: "flex", flexDirection: "column", gap: 3 }}>
              <span style={{ fontSize: 14.5, fontWeight: 600, lineHeight: 1.4 }} dangerouslySetInnerHTML={{ __html: sanitizeInlineHtml(w.title || "(no title)") }} />
              <span style={{ fontSize: 12.5, ...muted }}>
                {w.people.slice(0, PEOPLE_SHOWN).map((p, i) => (
                  <React.Fragment key={p.uid}>{i > 0 && ", "}<a href={`/curate/${encodeURIComponent(p.uid)}`} target="_blank" rel="noreferrer" style={{ color: "var(--pm-slate)" }}>{p.name || p.uid}</a></React.Fragment>
                ))}
                {w.people.length > PEOPLE_SHOWN && ` and ${w.people.length - PEOPLE_SHOWN} more`}
              </span>
            </div>
            <Button size="sm" variant="secondary" disabled={busy !== null} title="Keeps every copy, and doesn’t ask about them again" onClick={() => different(w)}>Different papers</Button>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 10 }}>
            {w.copies.map((c) => (
              <Copy key={c.key} copy={c} total={w.people.length} holders={w.people.filter((p) => p.holds.some((h) => h.key === c.key)).length}
                disabled={busy !== null} onKeep={mergeSteps(w, c.key).length ? () => keep(w, c) : null} />
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
