// "Already accepted" in /authorships' Duplicate records queue: publications a person has accepted
// twice, from Scopus / OpenAlex / Crossref and PubMed or each other, with the same title and year
// but different DOIs. One entry per work, however many co-authors hold it. Pure part (no DB), so
// tests/acceptedDuplicates.test.mjs can load it; the queries are in ./acceptedDuplicatesStore.

export interface DupCopy {
  key: string // 'PMID:<n>' or 'EXT:<articleId>', the external_dup_verdict pair keys
  source: string; title: string | null; venue: string | null; year: string | null
  doi: string | null; pubType: string | null; pmid: number | null; preprint: boolean
}
// One person's hold on one copy. recordId is null for a PubMed paper (there is nothing to merge away).
export interface DupHold { uid: string; name: string | null; workKey: string; copy: DupCopy; recordId: number | null }
export interface DupPerson { uid: string; name: string | null; holds: { key: string; recordId: number | null }[] }
export interface DupWork { workKey: string; title: string | null; copies: DupCopy[]; people: DupPerson[] }

// arXiv, bioRxiv / medRxiv (10.1101, and openRxiv's 10.64898), ChemRxiv, SSRN, Research Square,
// Preprints.org, Authorea, OSF, and eLife's versioned reviewed preprints (…elife.12345.1).
const PREPRINT_DOI = /^10\.(48550|1101|64898|26434|2139|21203|20944|22541|31234|31219|31223)\/|^10\.7554\/elife\.\d+\.\d+$/i
export const isPreprintCopy = (doi: string | null, pubType: string | null): boolean =>
  pubType === 'Preprint' || PREPRINT_DOI.test(String(doi || ''))

export const pairId = (uid: string, a: string, b: string) => `${uid}|${[a, b].sort().join('|')}`

// A recurring column ("Hepatology Highlights"): one or two words, every copy in the same journal.
// Those are separate issues, not copies. ponytail: a title rule, checked against the 105 groups on
// prod on 2026-12-16; a longer column title would need a curator's "Different papers" once.
const norm = (s: unknown) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
export const isRecurringColumn = (title: string | null, copies: DupCopy[]): boolean => {
  // PubMed adds a place to some names: "Hepatology (Baltimore, Md.)" is Scopus's "Hepatology".
  const venues = copies.map((c) => norm(c.venue)).sort((a, b) => a.length - b.length)
  return norm(title).split(' ').length <= 2 && !!venues[0] && venues.every((v) => v === venues[0] || v.startsWith(venues[0] + ' '))
}

// verdicts: pairId of every "Different papers" answer that applies.
export function groupWorks(holds: DupHold[], verdicts: Set<string>): DupWork[] {
  const byWork = new Map<string, DupHold[]>()
  for (const h of holds) byWork.set(h.workKey, [...(byWork.get(h.workKey) || []), h])
  const out: DupWork[] = []
  for (const [workKey, hs] of byWork) {
    const byUid = new Map<string, DupPerson>()
    for (const h of hs) {
      const p = byUid.get(h.uid) || { uid: h.uid, name: h.name, holds: [] }
      if (!p.holds.some((x) => x.key === h.copy.key && x.recordId === h.recordId)) p.holds.push({ key: h.copy.key, recordId: h.recordId })
      byUid.set(h.uid, p)
    }
    // A person stays while any two of their copies are still undecided. Two PubMed papers are
    // never a pair here: neither can be merged.
    const people = [...byUid.values()].filter((p) => p.holds.some((a, i) => p.holds.slice(i + 1).some((b) =>
      a.key !== b.key && (a.recordId != null || b.recordId != null) && !verdicts.has(pairId(p.uid, a.key, b.key)))))
    if (!people.length) continue
    const held = new Set(people.flatMap((p) => p.holds.map((h) => h.key)))
    const copies = [...new Map(hs.filter((h) => held.has(h.copy.key)).map((h) => [h.copy.key, h.copy])).values()]
      // PubMed first, then published versions, then preprints: the usual order of preference.
      .sort((a, b) => Number(b.pmid != null) - Number(a.pmid != null) || Number(a.preprint) - Number(b.preprint) || a.key.localeCompare(b.key))
    const title = copies[0]?.title || null
    if (isRecurringColumn(title, copies)) continue
    out.push({ workKey, title, copies, people: people.sort((a, b) => a.uid.localeCompare(b.uid)) })
  }
  return out.sort((a, b) => b.people.length - a.people.length || String(a.title).localeCompare(String(b.title)))
}

// What "Keep this one" does: for each person who holds the kept copy, their other copies merge
// into it. Someone without that copy is left alone, so nobody loses the work.
export interface MergeStep { uid: string; dropIds: number[]; keepId?: number; keepPmid?: number }
export function mergeSteps(work: DupWork, keepKey: string): MergeStep[] {
  const out: MergeStep[] = []
  for (const p of work.people) {
    const keep = p.holds.find((h) => h.key === keepKey)
    const dropIds = p.holds.filter((h) => h.key !== keepKey && h.recordId != null).map((h) => h.recordId as number)
    if (!keep || !dropIds.length) continue
    out.push(keep.recordId != null
      ? { uid: p.uid, dropIds, keepId: keep.recordId }
      : { uid: p.uid, dropIds, keepPmid: Number(keepKey.slice('PMID:'.length)) })
  }
  return out
}

// What "Different papers" records: every pair of copies each person holds.
export function differentPairs(work: DupWork): { uid: string; a: string; b: string }[] {
  return work.people.flatMap((p) => {
    const keys = [...new Set(p.holds.map((h) => h.key))]
    return keys.flatMap((a, i) => keys.slice(i + 1).map((b) => ({ uid: p.uid, a, b })))
  })
}
