// Unit tests for src/lib/acceptedDuplicates.ts (Duplicate records > Already accepted).
import test from 'node:test'
import assert from 'node:assert/strict'
const { groupWorks, mergeSteps, differentPairs, isPreprintCopy, pairId } = await import('../src/lib/acceptedDuplicates.ts')

const copy = (key, o = {}) => ({ key, source: key.startsWith('PMID') ? 'PUBMED' : 'SCOPUS', title: 'A long enough title', venue: 'J Test', year: '2025', doi: null, pubType: null, pmid: key.startsWith('PMID') ? Number(key.slice(5)) : null, preprint: false, ...o })
const hold = (uid, c, recordId) => ({ uid, name: null, workKey: 'w', copy: c, recordId })
const A = copy('EXT:SCOPUS:1'), B = copy('EXT:OPENALEX:W2', { preprint: true }), P = copy('PMID:99')

test('one work across people; keeping a copy merges only for people who hold it', () => {
  const [w] = groupWorks([hold('aa1', A, 1), hold('aa1', B, 2), hold('bb2', B, 3), hold('bb2', P, null), hold('cc3', A, 4)], new Set())
  assert.deepEqual(w.people.map((p) => p.uid), ['aa1', 'bb2']) // cc3 has one copy: nothing to decide
  assert.deepEqual(w.copies.map((c) => c.key), ['PMID:99', 'EXT:SCOPUS:1', 'EXT:OPENALEX:W2']) // PubMed first, preprint last
  assert.deepEqual(mergeSteps(w, 'EXT:SCOPUS:1'), [{ uid: 'aa1', dropIds: [2], keepId: 1 }])
  assert.deepEqual(mergeSteps(w, 'PMID:99'), [{ uid: 'bb2', dropIds: [3], keepPmid: 99 }])
})

test('"Different papers" takes the person off; a new third copy brings them back', () => {
  const holds = [hold('aa1', A, 1), hold('aa1', B, 2)]
  const [w] = groupWorks(holds, new Set())
  const verdicts = new Set(differentPairs(w).map((p) => pairId(p.uid, p.b, p.a)))
  assert.equal(groupWorks(holds, verdicts).length, 0)
  assert.equal(groupWorks([...holds, hold('aa1', P, null)], verdicts).length, 1)
})

test('two PubMed papers are never a pair', () => {
  assert.equal(groupWorks([hold('aa1', P, null), hold('aa1', copy('PMID:100'), null)], new Set()).length, 0)
})

test('a recurring column is left out; a short title in two venues is not', () => {
  const t = { title: 'Hepatology Highlights', venue: 'Hepatology' }
  const x = copy('EXT:1', t)
  assert.equal(groupWorks([hold('aa1', x, 1), hold('aa1', copy('EXT:2', t), 2)], new Set()).length, 0)
  assert.equal(groupWorks([hold('aa1', x, 1), hold('aa1', copy('EXT:2', { ...t, venue: 'Other' }), 2)], new Set()).length, 1)
  assert.equal(groupWorks([hold('aa1', x, 1), hold('aa1', copy('PMID:5', { ...t, title: 'Hepatology Highlights.', venue: 'Hepatology (Baltimore, Md.)' }), null)], new Set()).length, 0)
})

test('preprints', () => {
  for (const d of ['10.48550/arxiv.2605.25399', '10.64898/2026.06.10.731336', '10.7554/elife.112455.1']) assert.equal(isPreprintCopy(d, null), true, d)
  for (const d of ['10.7554/elife.112455', '10.1016/j.jocn.2019.08.115', null]) assert.equal(isPreprintCopy(d, null), false, String(d))
})
