// "Send to Scholars" on the /authorships ORCID panel: RPM proposes a (cwid, byline iD) pair, Scholars
// decides it. RPM never confirms an iD itself. Plan: Roadmap/rpm-orcid-to-scholars-not-in-scholars-plan.md
// (step 2).
//
// Tables (reciterdb, ReCiterDB migration table_rpm_orcid_proposal):
//   rpm_orcid_proposal     written here; PK (cwid, orcid), UNIQUE (orcid): one open proposal per iD.
//   scholars_person_orcid  Scholars' nightly export of its Not in Scholars decisions; read only.
//   scholar_active         Scholars' live-scholar export; `orcid` is the iD on file; read only.
//
// Everything here is pure: the handler takes its database, session and directory as deps, so
// tests/orcidProposal.test.mjs runs the whole route under plain node. The controller wires the real
// ones (controllers/db/orcidProposal.controller.ts).

import { isOrcid } from './orcidRecord'
import { mayReviewToken, realCwid, errorInfo, isMissingTable, isDuplicateKey } from './authorshipFeedback'
import { parseCwid } from '../utils/canonicalCwid'

/** ORCID_PROPOSAL=on turns the feature on. Anything else, or unset, is off: routes 404 and nothing renders. */
export const proposalFlagOn = (env: Record<string, string | undefined>): boolean =>
  String(env.ORCID_PROPOSAL || '').trim().toLowerCase() === 'on'

// ---------------------------------------------------------------------------- input

/** The stored form: hyphenated, upper-case X, valid check digit. Accepts an orcid.org URL or a
 *  lower-case x. Null when it isn't an iD. */
export function normOrcid(s: unknown): string | null {
  if (typeof s !== 'string') return null
  const v = s.trim().replace(/^https?:\/\/(www\.)?orcid\.org\//i, '').toUpperCase()
  return isOrcid(v) ? v : null
}

/** rpm_orcid_proposal.cwid is VARCHAR(32). */
export function normCwid(s: unknown): string | null {
  const c = parseCwid(typeof s === 'string' ? s : '')
  return c && c.length <= 32 ? c : null
}

export function parsePmid(v: unknown): number | null | undefined {
  if (v === undefined || v === null || v === '') return null
  const n = Number(v)
  return Number.isSafeInteger(n) && n > 0 ? n : undefined // undefined = present but not a pmid
}

// ---------------------------------------------------------------------------- state

export interface ProposalRow {
  cwid: string
  orcid: string
  pmid: number | null
  subject_name: string | null
  subject_title: string | null
  subject_department: string | null
  proposed_by: string
  proposed_at: Date | string
}

export interface DecisionRow {
  cwid: string
  orcid: string
  status: string // 'confirmed' | 'dismissed'
  decided_at: Date | string | null
  decided_by: string | null
}

export interface ScholarActiveRow { cwid: string; orcid: string | null }

/** What the database says about one (cwid, iD). */
export interface Facts {
  /** The open proposal for this iD, whoever it is for (UNIQUE on orcid, so at most one). */
  proposal: ProposalRow | null
  /** scholars_person_orcid rows for this cwid or for this iD. */
  decisions: DecisionRow[]
  /** scholar_active rows for this cwid or holding this iD. */
  scholarActive: ScholarActiveRow[]
}

export type ProposalState =
  | { state: 'none' }
  | { state: 'sent'; proposedAt: string | null; proposedBy: string; pmid: number | null }
  | { state: 'sent_other'; otherCwid: string; otherName: string | null }
  | { state: 'confirmed'; decidedAt: string | null }
  | { state: 'dismissed' }
  | { state: 'other_id'; onFile: string }
  | { state: 'held_other'; otherCwid: string }

const same = (a: unknown, b: unknown) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase()
const iso = (d: Date | string | null | undefined): string | null => {
  if (d == null || d === '') return null
  const t = d instanceof Date ? d : new Date(String(d).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(String(d)) ? '' : 'Z'))
  return Number.isNaN(t.getTime()) ? null : t.toISOString()
}

/** The one panel state for this person and this iD. Scholars' decisions win over RPM's proposal. */
export function proposalState(cwid: string, orcid: string, f: Facts): ProposalState {
  const mine = f.scholarActive.find((r) => same(r.cwid, cwid))
  const onFile = mine?.orcid ? String(mine.orcid).toUpperCase() : null
  const pair = f.decisions.find((d) => same(d.cwid, cwid) && same(d.orcid, orcid))
  if (onFile === orcid) return { state: 'confirmed', decidedAt: null }
  if (pair?.status === 'confirmed') return { state: 'confirmed', decidedAt: iso(pair.decided_at) }
  if (onFile) return { state: 'other_id', onFile }
  if (pair?.status === 'dismissed') return { state: 'dismissed' }
  const otherConfirmed = f.decisions.find((d) => same(d.cwid, cwid) && d.status === 'confirmed' && !same(d.orcid, orcid))
  if (otherConfirmed) return { state: 'other_id', onFile: String(otherConfirmed.orcid).toUpperCase() }
  // This iD is already someone else's in Scholars: Scholars would refuse it for this person.
  const holder = f.scholarActive.find((r) => !same(r.cwid, cwid) && same(r.orcid, orcid))
    ?? f.decisions.find((d) => !same(d.cwid, cwid) && same(d.orcid, orcid) && d.status === 'confirmed')
  if (holder) return { state: 'held_other', otherCwid: String(holder.cwid) }
  const p = f.proposal
  if (p && same(p.cwid, cwid)) {
    return { state: 'sent', proposedAt: iso(p.proposed_at), proposedBy: p.proposed_by, pmid: p.pmid == null ? null : Number(p.pmid) }
  }
  if (p) {
    // Scholars said the iD isn't the other person's, so it is free to send for someone else.
    const dismissed = f.decisions.some((d) => same(d.cwid, p.cwid) && same(d.orcid, orcid) && d.status === 'dismissed')
    if (!dismissed) return { state: 'sent_other', otherCwid: String(p.cwid), otherName: p.subject_name ?? null }
  }
  return { state: 'none' }
}

/**
 * Whether this cwid's own proposal for this iD can be withdrawn: it exists and Scholars has made no
 * decision on this pair (no scholars_person_orcid row, and scholar_active doesn't hold this iD for
 * them). Not the same as state 'sent': a pending proposal still shows 'other_id' or 'held_other'
 * when Scholars has something else on file, and it must stay withdrawable so it doesn't pin the iD.
 */
export function canWithdraw(cwid: string, orcid: string, f: Facts): boolean {
  if (!f.proposal || !same(f.proposal.cwid, cwid)) return false
  if (f.decisions.some((d) => same(d.cwid, cwid) && same(d.orcid, orcid))) return false
  return !f.scholarActive.some((r) => same(r.cwid, cwid) && same(r.orcid, orcid))
}

// ---------------------------------------------------------------------------- handler

export interface Subject { name: string | null; title: string | null; department: string | null }

export interface ProposalStore {
  facts(cwid: string, orcid: string): Promise<Facts>
  /** Plain INSERT: a duplicate key (a race on the unique iD) must throw errno 1062. */
  insert(row: ProposalRow): Promise<void>
  /** A repeat send for the same pair: the latest paper and curator win; the snapshot stays. */
  refresh(cwid: string, orcid: string, v: { pmid: number | null; proposed_by: string; proposed_at: Date }): Promise<void>
  /** Drop the dismissed proposal for `oldCwid` and insert `row` in one transaction. */
  replace(oldCwid: string, row: ProposalRow): Promise<void>
  remove(cwid: string, orcid: string): Promise<void>
  /** Display name for the GET answer (person row), null when unknown. */
  personName(cwid: string): Promise<string | null>
}

export interface ProposalDeps {
  env: Record<string, string | undefined>
  token(req: any): Promise<any>
  store: ProposalStore
  /** The person RPM assigned: `person` row first, then the directory. Null when neither knows them. */
  subject(cwid: string): Promise<Subject | null>
  now?: () => Date
  log?: (msg: string) => void
}

export interface Req { method?: string; query?: any; body?: any }
export interface Res { status(code: number): Res; json(body: any): any }

const clip = (s: string | null | undefined, n = 255): string | null => {
  const v = String(s ?? '').trim()
  return v ? v.slice(0, n) : null
}

/** GET ?cwid&orcid -> state; POST {cwid, orcid, pmid} sends; DELETE {cwid, orcid} withdraws. */
export function createOrcidProposalHandler(deps: ProposalDeps) {
  const log = deps.log ?? ((m: string) => console.log(m))
  const now = deps.now ?? (() => new Date())
  const fail = (where: string, e: any) => {
    const { name, code } = errorInfo(e)
    log(`[orcidProposal] ${where} failed name=${name} code=${code}${isMissingTable(e) ? ' (table missing; feature hidden)' : ''}`)
  }

  return async function handle(req: Req, res: Res): Promise<any> {
    if (!proposalFlagOn(deps.env)) return res.status(404).json({ message: 'Not found' })
    const method = String(req.method || '').toUpperCase()
    if (!['GET', 'POST', 'DELETE'].includes(method)) return res.status(405).json({ message: 'GET, POST and DELETE only' })

    let token: any
    try { token = await deps.token(req) } catch (e) { fail('session', e); return res.status(503).json({ message: 'Could not read the session' }) }
    if (!token) return res.status(401).json({ message: 'Not signed in' })
    if (!mayReviewToken(token)) return res.status(403).json({ message: 'Limited to Curator_All and Superuser' })
    const curator = realCwid(token)
    if (!curator) return res.status(403).json({ message: 'No curator identity on the session' })

    const src = method === 'GET' ? (req.query || {}) : (req.body && typeof req.body === 'object' ? req.body : (req.query || {}))
    const cwid = normCwid(src.cwid)
    const orcid = normOrcid(src.orcid)
    if (!cwid) return res.status(400).json({ message: 'cwid is not valid' })
    if (!orcid) return res.status(400).json({ message: 'orcid is not a valid ORCID iD' })
    const pmid = method === 'POST' ? parsePmid(src.pmid) : null
    if (pmid === undefined) return res.status(400).json({ message: 'pmid is not valid' })

    let facts: Facts
    try { facts = await deps.store.facts(cwid, orcid) } catch (e) {
      fail(`${method} read`, e)
      // Fail closed: the panel hides the button when it can't tell what Scholars has.
      if (method === 'GET') return res.status(200).json({ state: 'unavailable' })
      return res.status(503).json({ message: 'Proposals are not available' })
    }
    const st = proposalState(cwid, orcid, facts)

    if (method === 'GET') {
      let name: string | null = null
      if (st.state === 'dismissed') {
        name = facts.proposal && same(facts.proposal.cwid, cwid) ? facts.proposal.subject_name : null
        if (!name) { try { name = await deps.store.personName(cwid) } catch (e) { fail('name', e) } }
      }
      return res.status(200).json({ ...st, cwid, orcid, name, withdrawable: canWithdraw(cwid, orcid, facts) })
    }

    try {
      if (method === 'DELETE') {
        if (!facts.proposal || !same(facts.proposal.cwid, cwid)) return res.status(404).json({ message: 'No proposal to withdraw' })
        if (!canWithdraw(cwid, orcid, facts)) return res.status(409).json({ message: 'Scholars has already decided this pair', ...st })
        await deps.store.remove(cwid, orcid)
        // What the panel shows next: Scholars may still have something else on file for this person.
        return res.status(200).json({ ...proposalState(cwid, orcid, { ...facts, proposal: null }), cwid, orcid, withdrawable: false })
      }

      // POST
      const at = now()
      if (st.state === 'sent') {
        await deps.store.refresh(cwid, orcid, { pmid, proposed_by: curator, proposed_at: at })
        return res.status(200).json({ state: 'sent', cwid, orcid, proposedAt: at.toISOString(), proposedBy: curator, pmid })
      }
      if (st.state !== 'none') {
        const message = st.state === 'sent_other' ? 'This iD was already sent for someone else' : 'Scholars has already decided this'
        return res.status(409).json({ message, ...st })
      }
      let subject: Subject | null = null
      try { subject = await deps.subject(cwid) } catch (e) { fail('subject', e) }
      if (!subject) log(`[orcidProposal] no person or directory entry for the subject; sending without a snapshot`)
      const row: ProposalRow = {
        cwid, orcid, pmid,
        subject_name: clip(subject?.name), subject_title: clip(subject?.title), subject_department: clip(subject?.department),
        proposed_by: curator.slice(0, 64), proposed_at: at,
      }
      if (facts.proposal) await deps.store.replace(facts.proposal.cwid, row) // the other cwid's, dismissed in Scholars
      else await deps.store.insert(row)
      return res.status(201).json({ state: 'sent', cwid, orcid, proposedAt: at.toISOString(), proposedBy: curator, pmid })
    } catch (e) {
      if (isDuplicateKey(e)) return res.status(409).json({ message: 'This iD was just sent for someone else' })
      fail(`${method} write`, e)
      return res.status(isMissingTable(e) ? 503 : 500).json({ message: 'Could not save the proposal' })
    }
  }
}
