// "All manually added" (/authorships/manual-entries/all): a read-only list of every ACCEPTED
// external_record (Scopus / OpenAlex from /authorships, Crossref / OpenAlex from Add search,
// hand-entered), so curators can revisit what was confirmed. Each row carries "check" flags for
// likely duplicates; flagged rows come first.
//
//   DOI_PUBMED    same DOI as a PubMed paper the person has accepted. ReCiterDB's nightly
//                 supersede sweep (#346) retires these once it runs with =apply, so this should
//                 drain to zero; one that stays is worth a look.
//   TITLE_RECORD  same title + year (title_year_key) as another ACCEPTED record of the person
//                 with a different or missing DOI.
//   TITLE_PUBMED  same normalized title + year as an accepted PubMed paper with a different or
//                 missing DOI.
//
// The title flags are a prompt to check, not errors: many are separate issues of a recurring
// column ("Hepatology Highlights"), some are preprint vs published versions.
//
// analysis_summary_article holds synthetic NEGATIVE pmids for external articles, so every PubMed
// comparison keeps pmid > 0.
//
// Pure part (no DB) so tests/manuallyAdded.test.mjs can load it.

export type FlagKind = 'DOI_PUBMED' | 'TITLE_RECORD' | 'TITLE_PUBMED'
export interface FlagHit { id: number; kind: FlagKind; ref: string }

// kind / ref pinned to one collation: otherwise UNION refuses to mix the literals' connection
// collation with the columns' (ER 1271).
const u = (x: string) => `CONVERT(${x} USING utf8mb4) COLLATE utf8mb4_unicode_ci`

export const FLAG_SQL = `
SELECT DISTINCT e.id, ${u("'DOI_PUBMED'")} AS kind, ${u('pa.pmid')} AS ref
  FROM external_record e
  JOIN person_article pa ON pa.personIdentifier = e.uid AND pa.userAssertion = 'ACCEPTED' AND pa.pmid > 0
  JOIN analysis_summary_article s ON s.pmid = pa.pmid
 WHERE e.status = 'ACCEPTED' AND e.doi_norm IS NOT NULL AND LOWER(TRIM(s.doi)) = e.doi_norm
UNION
SELECT DISTINCT e.id, ${u("'TITLE_RECORD'")}, ${u("CONCAT(o.source_type, ' ', COALESCE(o.doi_norm, 'no DOI'))")}
  FROM external_record e
  JOIN external_record o ON o.uid = e.uid AND o.title_year_key = e.title_year_key AND o.id <> e.id AND o.status = 'ACCEPTED'
 WHERE e.status = 'ACCEPTED' AND e.title_year_key IS NOT NULL AND NOT (e.doi_norm <=> o.doi_norm)
UNION
SELECT DISTINCT e.id, ${u("'TITLE_PUBMED'")}, ${u('pa.pmid')}
  FROM external_record e
  JOIN person_article pa ON pa.personIdentifier = e.uid AND pa.userAssertion = 'ACCEPTED' AND pa.pmid > 0
  JOIN analysis_summary_article s ON s.pmid = pa.pmid
 WHERE e.status = 'ACCEPTED' AND e.title IS NOT NULL
   AND s.articleYear = REGEXP_SUBSTR(e.pub_date, '[0-9]{4}')
   AND TRIM(REGEXP_REPLACE(LOWER(s.articleTitle), '[^a-z0-9]+', ' ')) = TRIM(REGEXP_REPLACE(LOWER(e.title), '[^a-z0-9]+', ' '))
   AND NOT (LOWER(TRIM(s.doi)) <=> e.doi_norm)`

export const flagText = (f: FlagHit): string =>
  f.kind === 'DOI_PUBMED' ? `same DOI as accepted PMID ${f.ref}`
    : f.kind === 'TITLE_PUBMED' ? `same title + year as accepted PMID ${f.ref}`
      : `same title + year as another record (${f.ref})`

// Flag texts per record id, DOI matches first.
export function groupFlags(hits: FlagHit[]): Map<number, string[]> {
  const order: Record<FlagKind, number> = { DOI_PUBMED: 0, TITLE_PUBMED: 1, TITLE_RECORD: 2 }
  const out = new Map<number, string[]>()
  for (const h of [...hits].sort((a, b) => order[a.kind] - order[b.kind] || a.ref.localeCompare(b.ref))) {
    const id = Number(h.id)
    out.set(id, [...(out.get(id) || []), flagText(h)])
  }
  return out
}
