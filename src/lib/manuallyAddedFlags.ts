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
// ReCiterDB's nightly computes the flags into external_record_flag
// (update/computeExternalRecordFlags.py, v3.25); the live query took ~20 s on prod. The join
// drops records whose status changed since that run, and the ones a curator marked as checked.
// ponytail: a checked record stays unflagged even if a new duplicate turns up later; compare
// verified_at with a first-seen date on the flag row if that starts to matter.
//
// Pure part (no DB) so tests/manuallyAdded.test.mjs can load it.

export type FlagKind = 'DOI_PUBMED' | 'TITLE_RECORD' | 'TITLE_PUBMED'
export interface FlagHit { id: number; kind: FlagKind; ref: string }

export const FLAG_SQL = `
SELECT f.external_record_id AS id, f.flag AS kind, f.ref
  FROM external_record_flag f
  JOIN external_record e ON e.id = f.external_record_id AND e.status = 'ACCEPTED' AND e.verified_at IS NULL`

// When the nightly last built the table, as ISO UTC (computed_at is stored in UTC).
export const FLAGS_AS_OF_SQL =
  `SELECT DATE_FORMAT(MAX(computed_at), '%Y-%m-%dT%H:%i:%sZ') AS asOf FROM external_record_flag`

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
