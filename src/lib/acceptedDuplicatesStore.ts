// Queries for ./acceptedDuplicates. Which works to look at comes from external_record_flag, which
// ReCiterDB's nightly rebuilds (v3.25); everything about them is read live, so a record merged or
// removed today is already gone. Records with the same DOI as an accepted PubMed paper are left
// out: the nightly supersede sweep retires those by itself.

import { QueryTypes } from 'sequelize'
import sequelize from '../db/db'
import { getKnownPmidsByCwid } from './goldStandardRejections'
import { groupWorks, isPreprintCopy, pairId, type DupHold, type DupWork } from './acceptedDuplicates'

const select = (sql: string, replacements: any = {}) => sequelize.query(sql, { replacements, type: QueryTypes.SELECT }) as Promise<any[]>

export async function listAcceptedDuplicates(curator: string | null): Promise<DupWork[]> {
  const flagged = await select(
    `SELECT e.uid, e.title_year_key AS workKey, f.flag, f.ref
       FROM external_record_flag f JOIN external_record e ON e.id = f.external_record_id AND e.status = 'ACCEPTED'
      WHERE f.flag IN ('TITLE_RECORD', 'TITLE_PUBMED') AND e.title_year_key IS NOT NULL`)
  if (!flagged.length) return []
  const uids = [...new Set(flagged.map((f) => String(f.uid)))]
  const wanted = new Set(flagged.map((f) => `${f.uid}|${f.workKey}`))
  const pubmedFlags = flagged.filter((f) => f.flag === 'TITLE_PUBMED')
  const pmids = [...new Set(pubmedFlags.map((f) => Number(f.ref)))]
  const [records, names, verdictRows, papers, known] = await Promise.all([
    select(
      `SELECT e.id, e.uid, e.title_year_key AS workKey, e.article_id, e.source_type, e.title, e.container_title,
              e.doi_norm, e.pub_type, REGEXP_SUBSTR(e.pub_date, '[0-9]{4}') AS year
         FROM external_record e
        WHERE e.status = 'ACCEPTED' AND e.uid IN (:uids) AND e.title_year_key IN (:keys)
          AND NOT EXISTS (SELECT 1 FROM external_record_flag d WHERE d.external_record_id = e.id AND d.flag = 'DOI_PUBMED')`,
      { uids, keys: [...new Set(flagged.map((f) => f.workKey))] }),
    select(`SELECT personIdentifier AS uid, MIN(TRIM(CONCAT_WS(' ', firstName, lastName))) AS name
              FROM person WHERE personIdentifier IN (:uids) GROUP BY personIdentifier`, { uids }),
    // As on Curate: the answers given for everyone, and this curator's own.
    select('SELECT uid, key_a, key_b FROM external_dup_verdict WHERE uid IN (:uids) AND (scope_cwid IS NULL OR scope_cwid = :curator)', { uids, curator }),
    pmids.length ? select(
      `SELECT pmid, articleTitle, journalTitleVerbose, articleYear, doi, pubType FROM analysis_summary_article WHERE pmid IN (:pmids)`, { pmids }) : [],
    pmids.length ? getKnownPmidsByCwid(pubmedFlags.map((f) => String(f.uid))) : {},
  ])
  // That lookup turns an outage into "nobody has accepted anything", which would hide the PubMed pairs.
  if (pmids.length && !Object.keys(known).length) throw new Error('GoldStandard lookup returned nothing')

  const nameOf = new Map(names.map((n) => [String(n.uid), n.name || null]))
  const paperOf = new Map(papers.map((p) => [Number(p.pmid), p]))
  const holds: DupHold[] = []
  for (const r of records) {
    if (!wanted.has(`${r.uid}|${r.workKey}`)) continue
    holds.push({
      uid: r.uid, name: nameOf.get(r.uid) ?? null, workKey: r.workKey, recordId: Number(r.id),
      copy: {
        key: `EXT:${r.article_id}`, source: r.source_type, title: r.title, venue: r.container_title, year: r.year || null,
        doi: r.doi_norm, pubType: r.pub_type, pmid: null, preprint: isPreprintCopy(r.doi_norm, r.pub_type),
      },
    })
  }
  for (const f of pubmedFlags) {
    const pmid = Number(f.ref)
    const p = paperOf.get(pmid)
    // Only a PMID the person still has accepted can take the other copy in.
    if (!p || !(known as Record<string, Set<number>>)[f.uid]?.has(pmid)) continue
    const doi = p.doi ? String(p.doi).trim().toLowerCase() : null
    holds.push({
      uid: f.uid, name: nameOf.get(f.uid) ?? null, workKey: f.workKey, recordId: null,
      copy: {
        key: `PMID:${pmid}`, source: 'PUBMED', title: p.articleTitle, venue: p.journalTitleVerbose, year: p.articleYear ? String(p.articleYear) : null,
        doi, pubType: p.pubType, pmid, preprint: isPreprintCopy(doi, p.pubType),
      },
    })
  }
  return groupWorks(holds, new Set(verdictRows.map((v) => pairId(String(v.uid), v.key_a, v.key_b))))
}
