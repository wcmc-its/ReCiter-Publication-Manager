// Queries for the "All manually added" report; the flag SQL and its meaning are in
// ./manuallyAddedFlags.

import { QueryTypes } from 'sequelize'
import sequelize from '../db/db'
import { FLAG_SQL, FLAGS_AS_OF_SQL, groupFlags, type FlagHit } from './manuallyAddedFlags'

const noTable = (e: any) => { const o = e?.original || e?.parent || e; return o?.errno === 1146 || o?.code === 'ER_NO_SUCH_TABLE' }

// Flags as of ReCiterDB's last nightly. Before its v3.25 table exists: no flags, at = null.
async function loadFlags(): Promise<{ at: string | null; flags: Map<number, string[]> }> {
  try {
    const hits = await sequelize.query(FLAG_SQL, { type: QueryTypes.SELECT }) as FlagHit[]
    const [asOf] = await sequelize.query(FLAGS_AS_OF_SQL, { type: QueryTypes.SELECT }) as { asOf: string | null }[]
    return { at: asOf?.asOf || null, flags: groupFlags(hits) }
  } catch (e) {
    if (noTable(e)) return { at: null, flags: new Map() }
    throw e
  }
}

export const ALL_LIMIT = 2000

const ROW_SQL = (where: string, limit: string) => `
SELECT er.id, er.uid, p.personName, er.source_type AS source, er.method, er.added_by AS addedBy,
       er.added_at AS addedAt, er.status_by AS confirmedBy, er.status_at AS confirmedAt, er.pub_type AS pubType,
       REGEXP_SUBSTR(er.pub_date, '[0-9]{4}') AS year, er.title, er.container_title AS venue, er.doi, er.pmid,
       er.scopus_eid AS scopusEid, er.openalex_id AS openalexId,
       er.verified_by AS checkedBy, er.verified_at AS checkedAt
  FROM external_record er
  -- person.personIdentifier is not unique on dev: one name per uid, or rows would repeat.
  LEFT JOIN (SELECT personIdentifier, MIN(TRIM(CONCAT_WS(' ', firstName, middleName, lastName))) AS personName
               FROM person GROUP BY personIdentifier) p ON p.personIdentifier = er.uid
 WHERE er.status = 'ACCEPTED' AND ${where}
 ORDER BY er.added_at DESC, er.id DESC ${limit}`

// view 'flagged': every flagged record. view 'all': the most recent ALL_LIMIT records, or all of
// one person's when uid is given. Flagged rows sort first either way.
export async function listManuallyAdded(opts: { view: 'flagged' | 'all'; uid?: string | null }) {
  const { at, flags } = await loadFlags()
  const uid = (opts.uid || '').trim().toLowerCase()
  const ids = [...flags.keys()]
  let rows: any[] = []
  if (uid) {
    rows = await sequelize.query(ROW_SQL('er.uid = :uid', ''), { replacements: { uid }, type: QueryTypes.SELECT }) as any[]
    if (opts.view === 'flagged') rows = rows.filter((r) => flags.has(Number(r.id)))
  } else if (opts.view === 'flagged') {
    rows = ids.length ? await sequelize.query(ROW_SQL('er.id IN (:ids)', ''), { replacements: { ids }, type: QueryTypes.SELECT }) as any[] : []
  } else {
    rows = await sequelize.query(ROW_SQL('1 = 1', `LIMIT ${ALL_LIMIT}`), { type: QueryTypes.SELECT }) as any[]
  }
  const [totals] = await sequelize.query(
    `SELECT COUNT(*) AS records, COUNT(DISTINCT uid) AS people FROM external_record WHERE status = 'ACCEPTED'`,
    { type: QueryTypes.SELECT },
  ) as { records: number; people: number }[]
  const out = rows.map((r) => ({ ...r, id: Number(r.id), pmid: r.pmid == null ? null : Number(r.pmid), check: flags.get(Number(r.id)) || [] }))
  // Stable: flagged first, otherwise newest first as the SQL returned them.
  out.sort((a, b) => Number(b.check.length > 0) - Number(a.check.length > 0))
  return {
    rows: out,
    totals: { records: Number(totals?.records || 0), people: Number(totals?.people || 0), flagged: flags.size },
    flagsAsOf: at,
    limited: !uid && opts.view === 'all' && rows.length >= ALL_LIMIT,
  }
}
