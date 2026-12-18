// The Manual entries review queue (/authorships/manual-entries): hand-entered records
// (source_type MANUAL, ACCEPTED), by default only those no curator has verified yet, each with
//   - dup:  checkExternalDup run again now, so a work that reached the person's record after
//           it was entered by hand (PubMed candidate, accepted PMID, another source) shows up;
//   - lint: formatting issues (manualLint).
// verified_by / verified_at come from ReCiterDB setup/alter_external_record_verified_v3.24.sql
// and are read and written here with raw SQL, not through the ExternalRecord model, so a deploy
// that beats the DDL breaks only this queue, not every external-record query.

import { QueryTypes } from 'sequelize'
import sequelize from '../db/db'
import models from '../db/sequelize'
import { loadDupContext } from './externalStore'
import { checkExternalDup } from './externalDupCheck'
import { apiRecordOf } from './externalRecordShape'
import { manualLint } from './manualLint'
import { isPossibleDuplicate } from './pubTypes'
import { medlineFor } from './medlineStatus'
import { manFieldsFor } from '../utils/manualEntry'

// ponytail: per-row recheck on every load (one GoldStandard read per person). Fine at today's
// volume (a handful of rows); past ~1k unverified rows, move dup + lint into the nightly.
const QUEUE_LIMIT = 500

const plain = (m: any) => (m && typeof m.get === 'function' ? m.get({ plain: true }) : m)

// all: verified entries too, newest first, so they can be revisited.
export async function listManualQueue(all = false) {
  const head = await sequelize.query(
    `SELECT er.id, p.personName, er.verified_by AS verifiedBy, er.verified_at AS verifiedAt
       FROM external_record er
       -- person.personIdentifier is not unique on dev: one name per uid, or rows would repeat.
       LEFT JOIN (SELECT personIdentifier, MIN(TRIM(CONCAT_WS(' ', firstName, middleName, lastName))) AS personName
                    FROM person GROUP BY personIdentifier) p ON p.personIdentifier = er.uid
      WHERE er.source_type = 'MANUAL' AND er.status = 'ACCEPTED' ${all ? '' : 'AND er.verified_at IS NULL'}
      ORDER BY ${all ? 'er.added_at DESC, er.id DESC' : 'er.added_at, er.id'}
      LIMIT ${QUEUE_LIMIT}`,
    { type: QueryTypes.SELECT },
  ) as { id: number; personName: string | null; verifiedBy: string | null; verifiedAt: string | null }[]
  if (!head.length) return []
  const rows = (await models.ExternalRecord.findAll({ where: { id: head.map((h) => Number(h.id)) } })).map(plain)
  const byId = new Map(rows.map((r: any) => [Number(r.id), r]))
  const ctxByUid = new Map<string, any>()
  for (const uid of new Set(rows.map((r: any) => r.uid as string))) ctxByUid.set(uid, await loadDupContext(uid))

  // MEDLINE status for the journal-article types (the ones with the NIH box); one lookup per
  // journal, in turn, to stay under eutils' unkeyed rate.
  const isArticle = (r: any) => manFieldsFor({ type: r.pub_type || 'Academic Article' }).some((s) => s.key === 'nih')
  const medline = new Map<string, any>()
  for (const r of rows as any[]) {
    const j = String(r.container_title || '').trim()
    if (j && isArticle(r) && !medline.has(j)) medline.set(j, await medlineFor(j))
  }

  return head.map((h) => {
    const row: any = byId.get(Number(h.id))
    if (!row) return null
    const ctx = ctxByUid.get(row.uid)
    const known = new Set([...(ctx.knownPmids || [])].map(Number))
    const self = Number(row.id)
    const dup = checkExternalDup({ ...row, pmid: row.pmid == null ? null : Number(row.pmid) }, {
      ...ctx,
      existing: (ctx.existing || []).filter((e: any) => Number(e.id) !== self),
      rejections: (ctx.rejections || []).filter((x: any) => x.record_id == null || Number(x.record_id) !== self),
    })
    const record = apiRecordOf(row)
    return {
      record,
      personName: h.personName || null,
      verifiedBy: h.verifiedBy || null,
      verifiedAt: h.verifiedAt || null,
      // A PMID match the person has already accepted can be merged into straight away.
      matches: dup.matches.map((m: any) => ({ ...m, accepted: /^\d+$/.test(String(m.matchedId)) && known.has(Number(m.matchedId)) })),
      lint: manualLint(record),
      medline: medline.get(String(row.container_title || '').trim()) || null,
    }
  }).filter(Boolean)
}

// Verify (cwid set) or un-verify (null). One EDIT event per record keeps the audit trail in
// external_record_event, whose action ENUM has no VERIFY.
export async function setVerified(ids: number[], actor: { cwid: string; impersonatedBy?: string | null } | null) {
  if (!ids.length) return 0
  return sequelize.transaction(async (t) => {
    const rows = await sequelize.query(
      `SELECT id, uid, verified_by, verified_at FROM external_record WHERE id IN (:ids) AND source_type = 'MANUAL' FOR UPDATE`,
      { replacements: { ids }, type: QueryTypes.SELECT, transaction: t },
    ) as any[]
    if (!rows.length) return 0
    // verified_by is the person who checked: the real admin under View as, not the target.
    const who = actor ? (actor.impersonatedBy || actor.cwid) : null
    await sequelize.query(
      `UPDATE external_record SET verified_by = :cwid, verified_at = ${actor ? 'CURRENT_TIMESTAMP(3)' : 'NULL'} WHERE id IN (:ids)`,
      { replacements: { ids: rows.map((r) => r.id), cwid: who }, transaction: t },
    )
    if (actor) {
      await models.ExternalRecordEvent.bulkCreate(rows.map((r) => ({
        record_id: r.id, uid: r.uid, action: 'EDIT' as const, actor: actor.cwid, impersonated_by: actor.impersonatedBy ?? null,
        note: 'Verified (Manual entries review)', diff_json: JSON.stringify({ verified_by: [r.verified_by ?? null, who] }),
      })), { transaction: t })
    }
    return rows.length
  })
}

// An edit made outside the review puts the record back in the queue. Best effort: before the
// v3.24 DDL there is no column and nothing has been verified, so there is nothing to clear.
export async function clearVerified(id: number) {
  try { await setVerified([id], null) } catch (e) { console.warn('[manualReview] clearVerified skipped:', (e as Error).message) }
}

// "Find matches": the record's title in Crossref and OpenAlex, kept when title + year match
// (isPossibleDuplicate); a DOI there resolves to a PMID through PubMed.
export async function findMatches(record: any, deps: {
  crossref: (title: string) => Promise<any[]>
  openalex: (title: string) => Promise<any[]>
  pmidForDoi: (doi: string) => Promise<number | null>
}) {
  const title = String(record?.title || '').trim()
  if (!title) return []
  const me = { title, date: record.pubDate }
  const [cr, oa] = await Promise.all([
    deps.crossref(title).catch(() => []),
    deps.openalex(title).catch(() => []),
  ])
  const seen = new Set<string>()
  const out: any[] = []
  for (const [source, list] of [['Crossref', cr], ['OpenAlex', oa]] as const) {
    for (const w of list || []) {
      if (!isPossibleDuplicate(me, { title: w.title, date: w.pubDate })) continue
      const key = String(w.doi || w.articleId || w.title).toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ source, title: w.title, journal: w.journalOrVenue ?? null, pubDate: w.pubDate ?? null, doi: w.doi ?? null, pmid: w.pmid ?? null })
    }
  }
  for (const m of out) if (!m.pmid && m.doi) m.pmid = await deps.pmidForDoi(m.doi).catch(() => null)
  return out
}
