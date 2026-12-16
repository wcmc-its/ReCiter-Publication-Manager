import type { NextApiRequest, NextApiResponse } from 'next'
import { apiKeyOk, send, sessionOf, storeOff, type Reply, type Session } from './external.controller'
import { externalStoreMode, getRecord } from '../../src/lib/externalStore'
import { listManualQueue, setVerified, findMatches } from '../../src/lib/manualReview'
import { listManuallyAdded } from '../../src/lib/manuallyAdded'
import { mayReviewToken } from '../../src/lib/authorshipFeedback'
import { getKnownPmidsByCwid } from '../../src/lib/goldStandardRejections'
import { searchCrossref } from '../crossref.controller'
import { searchOpenAlex } from '../openalex.controller'
import { findPubmedByDoi } from '../pubmedLookup.controller'

// Manual entries review (/authorships/manual-entries). Same audience as /authorships:
// Curator_All or Superuser, judged on the effective (View as) token like every other write.

const fail = (status: number, message: string): Reply => ({ status, body: { statusCode: status, message } })

async function guard(req: NextApiRequest, res: NextApiResponse, method: string): Promise<Session | null> {
  if (req.method !== method) { send(res, fail(400, `HTTP Method supported is ${method}`)); return null }
  if (!apiKeyOk(req, res)) return null
  if (externalStoreMode() !== 'mysql') { send(res, storeOff()); return null }
  const s = await sessionOf(req)
  if (!s.actor) { send(res, fail(401, 'Your session has expired. Please sign in again.')); return null }
  if (!mayReviewToken(s.eff)) { send(res, fail(403, 'Manual entry review is limited to Curator_All and Superuser')); return null }
  return s
}

const run = async (res: NextApiResponse, label: string, fn: () => Promise<Reply>) => {
  try { return send(res, await fn()) } catch (e) {
    console.error(`[manual-review] ${label} failed:`, e)
    return send(res, fail(500, 'Internal server error'))
  }
}

// GET ?view=all: every hand-entered record, verified ones too. Default: the ones to review.
export async function manualQueueHandler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await guard(req, res, 'GET'))) return
  return run(res, 'list', async () => ({ status: 200, body: { statusCode: 200, rows: await listManualQueue(req.query.view === 'all') } }))
}

// GET ?view=flagged|all&uid=: every ACCEPTED external record, with likely-duplicate flags
// (/authorships/manual-entries/all).
export async function manuallyAddedHandler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await guard(req, res, 'GET'))) return
  const view = req.query.view === 'all' ? 'all' : 'flagged'
  const uid = typeof req.query.uid === 'string' ? req.query.uid : null
  return run(res, 'manually-added', async () => ({ status: 200, body: { statusCode: 200, ...(await listManuallyAdded({ view, uid })) } }))
}

// POST {ids[], verified?: boolean (default true)}
export async function manualVerifyHandler(req: NextApiRequest, res: NextApiResponse) {
  const s = await guard(req, res, 'POST')
  if (!s) return
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : []
  if (!ids.length || ids.some((n: number) => !Number.isInteger(n) || n <= 0)) return send(res, fail(400, 'ids must be record ids'))
  const on = req.body?.verified !== false
  const verifiedBy = on ? (s.actor?.impersonatedBy || s.actor?.cwid) : null
  return run(res, 'verify', async () => ({ status: 200, body: { statusCode: 200, updated: await setVerified(ids, on ? s.actor : null), verifiedBy } }))
}

// POST {id}: possible copies of the record in Crossref / OpenAlex (with a PubMed PMID when the
// DOI resolves), each marked accepted when the person already holds that PMID.
export async function manualMatchesHandler(req: NextApiRequest, res: NextApiResponse) {
  if (!(await guard(req, res, 'POST'))) return
  const id = Number(req.body?.id)
  if (!Number.isInteger(id) || id <= 0) return send(res, fail(400, 'id must be a record id'))
  return run(res, 'matches', async () => {
    const rec = await getRecord(id)
    if (!rec || rec.sourceType !== 'MANUAL') return fail(404, `No manual record ${id}`)
    const search = async (fn: (r: any) => Promise<any>, query: string) => {
      const r = await fn({ body: { query } } as any)
      return r.statusCode === 200 && Array.isArray(r.statusText) ? r.statusText : []
    }
    const matches = await findMatches(rec, {
      crossref: (t) => search(searchCrossref, t),
      openalex: (t) => search(searchOpenAlex, t),
      pmidForDoi: findPubmedByDoi,
    })
    const known = (await getKnownPmidsByCwid([rec.uid]))[rec.uid] || new Set<number>()
    return { status: 200, body: { statusCode: 200, matches: matches.map((m) => ({ ...m, accepted: m.pmid != null && known.has(Number(m.pmid)) })) } }
  })
}
