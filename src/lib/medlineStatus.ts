// Is a hand-entered record's journal currently indexed for MEDLINE? (Drew Wright, library: a
// MEDLINE journal's articles reach PubMed on their own, so they need no hand entry.) Manual
// records carry only the journal name, so the NLM Catalog is searched by title and a journal
// counts only when its full title or MEDLINE abbreviation is exactly the name entered.
// Anything ambiguous or failed is 'unknown', never a guess.
// The catalog's status is today's: a journal added to (or dropped from) MEDLINE since the
// article came out reads as it is now.

export type Medline = { status: 'indexed' | 'not-indexed' | 'unknown'; url: string | null }

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/'
const CATALOG = 'https://www.ncbi.nlm.nih.gov/nlmcatalog/'

// "The Journal of Medical Internet Research." and "journal of medical internet research" match.
export const normTitle = (s: unknown): string =>
  String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/^the /, '')

// A main title can carry a subtitle ("Academic medicine : journal of the Association of American
// Medical Colleges."), so it also counts without one.
const titlesOf = (d: any): string[] =>
  [d?.medlineta, d?.isoabbreviation, ...(d?.titlemainlist || []).flatMap((t: any) => [t?.title, String(t?.title || '').split(/\s[:/=]\s/)[0]])]
    .filter(Boolean)

// The verdict from the catalog summaries of the search's hits.
export function medlineFromSummaries(journal: string, docs: any[]): Medline {
  const want = normTitle(journal)
  const hits = docs.filter((d) => titlesOf(d).some((t) => normTitle(t) === want))
  const states = new Set(hits.map((d) => (d.currentindexingstatus === 'Y' ? 'indexed' : 'not-indexed')))
  if (!hits.length || states.size > 1) {
    return { status: 'unknown', url: want ? `${CATALOG}?term=${encodeURIComponent(`"${journal.trim()}"[jt] AND ncbijournals[sb]`)}` : null }
  }
  // Several records (title changes, print and online editions) can share the status.
  return { status: [...states][0] as Medline['status'], url: `${CATALOG}${hits[0].uid}` }
}

// Unkeyed eutils answers 429 past ~3 requests a second (sooner in bursts): back off and retry.
// NCBI_API_KEY, when the pod has one, raises that to 10.
const getJson = async (fetchFn: typeof fetch, url: string, wait = 600) => {
  const key = process.env.NCBI_API_KEY ? `&api_key=${encodeURIComponent(process.env.NCBI_API_KEY)}` : ''
  for (let i = 0; ; i++) {
    const r = await fetchFn(url + key, { headers: { 'User-Agent': 'reciter-pub-manager-server' } })
    if (r.ok) return r.json()
    if (r.status !== 429 || i >= 3) throw new Error(`NLM Catalog HTTP ${r.status}`)
    await new Promise((res) => setTimeout(res, wait * 2 ** i))
  }
}

// Exact matches among this catalog search's journals (up to 200; the filters keep it small).
async function exactHits(fetchFn: typeof fetch, name: string, filter: string): Promise<any[]> {
  const q = name.replace(/"/g, '')
  const term = `("${q}"[jt] OR "${q}"[ta]) AND ${filter}`
  const s = await getJson(fetchFn, `${EUTILS}esearch.fcgi?db=nlmcatalog&retmode=json&retmax=200&term=${encodeURIComponent(term)}`)
  const ids: string[] = s?.esearchresult?.idlist || []
  if (!ids.length) return []
  const sum = await getJson(fetchFn, `${EUTILS}esummary.fcgi?db=nlmcatalog&retmode=json&id=${ids.join(',')}`)
  const res = sum?.result || {}
  const want = normTitle(name)
  return (res.uids || []).map((u: string) => res[u]).filter((d: any) => titlesOf(d).some((t) => normTitle(t) === want))
}

// A common title ("Nature", "Academic Medicine") matches hundreds of catalog records, so the
// currently indexed journals are searched first, and the rest only when none of those match.
export async function lookupMedline(journal: string, fetchFn: typeof fetch = fetch): Promise<Medline> {
  const name = String(journal ?? '').trim()
  if (!normTitle(name)) return { status: 'unknown', url: null }
  const indexed = await exactHits(fetchFn, name, 'currentlyindexed[All]')
  if (indexed.length) return medlineFromSummaries(name, indexed)
  return medlineFromSummaries(name, await exactHits(fetchFn, name, 'ncbijournals[sb] NOT currentlyindexed[All]'))
}

// ponytail: in-process cache, one day; per pod, so a restart or another pod asks again. Fine
// for a handful of manual entries; past a few hundred journals, set NCBI_API_KEY or cache in the DB.
const DAY = 24 * 3600 * 1000
const cache = new Map<string, { at: number; v: Promise<Medline> }>()

export function medlineFor(journal: string): Promise<Medline> {
  const k = normTitle(journal)
  const hit = cache.get(k)
  if (hit && Date.now() - hit.at < DAY) return hit.v
  const v = lookupMedline(journal).catch((e) => {
    console.warn('[medlineStatus]', (e as Error).message)
    cache.delete(k) // a failed lookup is retried on the next load
    return { status: 'unknown', url: null } as Medline
  })
  cache.set(k, { at: Date.now(), v })
  return v
}
