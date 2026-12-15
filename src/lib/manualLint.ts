// Formatting checks for hand-entered records (the Manual entries review queue). Pure: takes the
// record as apiRecordOf returns it and lists what a curator should look at. Each issue is short
// enough to show as a chip. Tested in tests/manualLint.test.mjs.
// ponytail: regex heuristics tuned on no real data yet; add the worst real entries to the test
// as curators find them, and adjust here.

export interface LintIssue { field: 'title' | 'journal' | 'date' | 'authors'; text: string }

const letters = (s: string) => s.replace(/[^A-Za-z]/g, '')
// A citation tail pasted into a field: "2019;12(3):45-67", "Vol. 12, pp. 45-67", "12(3):45".
const CITATION = /(\b(19|20)\d{2}\s*;\s*\d+)|(\b\d+\s*\(\s*\d+\s*\)\s*:\s*\d+)|(\bvol\.?\s*\d+)|(\bpp?\.\s*\d+\s*[-–]\s*\d+)/i
const YEAR = /\b(19|20)\d{2}\b/
const DOI_IN_TEXT = /\b10\.\d{4,9}\/\S+/

export function manualLint(r: any): LintIssue[] {
  const out: LintIssue[] = []
  const title = String(r?.title ?? '').trim()
  const journal = String(r?.journalOrVenue ?? '').trim()
  const authors: string[] = Array.isArray(r?.authors) ? r.authors.map((a: any) => String(a ?? '').trim()).filter(Boolean) : []

  if (title) {
    const L = letters(title)
    if (L.length >= 12 && L === L.toUpperCase()) out.push({ field: 'title', text: 'Title is all capitals' })
    else if (L.length >= 12 && L === L.toLowerCase()) out.push({ field: 'title', text: 'Title is all lowercase' })
    if (CITATION.test(title)) out.push({ field: 'title', text: 'Title contains citation details' })
    if (DOI_IN_TEXT.test(title)) out.push({ field: 'title', text: 'Title contains a DOI' })
    if (title.length > 300) out.push({ field: 'title', text: 'Title is over 300 characters' })
  }
  // A year alone is normal in a conference venue ("AMIA 2023 Annual Symposium"); only a journal is flagged for it.
  const venueHasYear = YEAR.test(journal) && !/proceedings|symposium|conference|congress|meeting|workshop/i.test(journal)
  if (journal && (CITATION.test(journal) || venueHasYear)) out.push({ field: 'journal', text: 'Journal contains a year or volume' })
  if (!YEAR.test(String(r?.pubDate ?? ''))) out.push({ field: 'date', text: 'No year' })
  if (!authors.length) out.push({ field: 'authors', text: 'No authors' })
  // One "author" holding several people: "Smith J, Jones K, Lee M" or "Smith J and Jones K".
  // Commas don't survive the server's name parsing, so a long single name is the other tell.
  else if (authors.length === 1 && (/,.*,/.test(authors[0]) || /\s(and|&)\s/i.test(authors[0]) || authors[0].split(/\s+/).length >= 5)) {
    out.push({ field: 'authors', text: 'Author list looks unsplit' })
  }
  if (authors.length && r?.targetAuthorIndex == null) out.push({ field: 'authors', text: 'Person not marked in the author list' })
  return out
}
