// Unit tests for src/lib/medlineStatus.ts: exact title or abbreviation match against NLM Catalog
// summaries, 'unknown' when nothing or conflicting records match. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'

const { normTitle, medlineFromSummaries, lookupMedline } = await import('../src/lib/medlineStatus.ts')

const jmir = { uid: '100959882', titlemainlist: [{ title: 'Journal of medical Internet research.' }], medlineta: 'J Med Internet Res', currentindexingstatus: 'Y' }
const jmirCancer = { uid: '101663784', titlemainlist: [{ title: 'JMIR cancer.' }], medlineta: 'JMIR Cancer', currentindexingstatus: 'Y' }
const cureus = { uid: '101596737', titlemainlist: [{ title: 'Cure\u0304us.' }], medlineta: 'Cureus', currentindexingstatus: 'N' }

test('normTitle ignores case, punctuation, accents and a leading The', () => {
  assert.equal(normTitle('The Journal of Medical Internet Research.'), normTitle('journal of medical internet research'))
  assert.equal(normTitle('Curēus.'), 'cureus')
})

test('exact title or MEDLINE abbreviation decides; near titles do not', () => {
  assert.deepEqual(medlineFromSummaries('Journal of Medical Internet Research', [jmirCancer, jmir]),
    { status: 'indexed', url: 'https://www.ncbi.nlm.nih.gov/nlmcatalog/100959882' })
  assert.equal(medlineFromSummaries('J Med Internet Res', [jmir]).status, 'indexed')
  assert.equal(medlineFromSummaries('Cureus', [cureus]).status, 'not-indexed')
  assert.equal(medlineFromSummaries('JMIR', [jmir, jmirCancer]).status, 'unknown')
  const acadMed = { uid: '8904605', titlemainlist: [{ title: 'Academic medicine : journal of the Association of American Medical Colleges.' }], medlineta: 'Acad Med', currentindexingstatus: 'Y' }
  assert.equal(medlineFromSummaries('Academic Medicine', [acadMed]).status, 'indexed')
})

test('no match or conflicting records is unknown, with a catalog search link', () => {
  const r = medlineFromSummaries('Made Up Journal', [])
  assert.equal(r.status, 'unknown')
  assert.match(r.url, /nlmcatalog\/\?term=/)
  assert.equal(medlineFromSummaries('Cureus', [cureus, { ...cureus, uid: '1', currentindexingstatus: 'Y' }]).status, 'unknown')
})

// A fake catalog: the indexed search finds `indexed`, the other search `other`.
const catalog = (indexed, other, urls = []) => {
  let docs = indexed // esummary answers for the last esearch
  return async (u) => {
  urls.push(u)
  if (u.includes('esearch')) docs = decodeURIComponent(u).includes('NOT currentlyindexed') ? other : indexed
  const body = u.includes('esearch') ? { esearchresult: { idlist: docs.map((d) => d.uid) } }
    : { result: Object.fromEntries([['uids', docs.map((d) => d.uid)], ...docs.map((d) => [d.uid, d])]) }
  return { ok: true, json: async () => body }
  }
}

test('lookupMedline: indexed journals first, the rest only when none match', async () => {
  const urls = []
  assert.equal((await lookupMedline('J Med Internet Res', catalog([jmir], [], urls))).status, 'indexed')
  assert.equal(urls.length, 2)
  assert.equal((await lookupMedline('Cureus', catalog([], [cureus]))).status, 'not-indexed')
  // a near title among the indexed ones does not stop the second search
  assert.equal((await lookupMedline('Cureus', catalog([jmirCancer], [cureus]))).status, 'not-indexed')
  assert.equal((await lookupMedline('Nothing', catalog([jmir], [cureus]))).status, 'unknown')
  assert.equal((await lookupMedline('  ', catalog([], []))).status, 'unknown')
})

test('a 429 is retried; other errors throw', async () => {
  let n = 0
  const ok = catalog([cureus], [])
  const flaky = async (u) => (++n === 1 ? { ok: false, status: 429 } : ok(u))
  assert.equal((await lookupMedline('Cureus', flaky)).status, 'not-indexed') // cureus stands in as indexed here: only the retry is tested
  await assert.rejects(lookupMedline('Cureus', async () => ({ ok: false, status: 500 })), /HTTP 500/)
})
