// Unit tests for src/lib/manuallyAdded.ts ("All manually added" report). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'

const { groupFlags, flagText, FLAG_SQL } = await import('../src/lib/manuallyAddedFlags.ts')

test('flags group per record, DOI match first', () => {
  const m = groupFlags([
    { id: 7, kind: 'TITLE_RECORD', ref: 'SCOPUS 10.1/x' },
    { id: 7, kind: 'DOI_PUBMED', ref: '123' },
    { id: '9', kind: 'TITLE_PUBMED', ref: '456' },
  ])
  assert.deepEqual(m.get(7), ['same DOI as accepted PMID 123', 'same title + year as another record (SCOPUS 10.1/x)'])
  assert.deepEqual(m.get(9), ['same title + year as accepted PMID 456'])
  assert.equal(m.size, 2)
})

test('flag text', () => {
  assert.equal(flagText({ id: 1, kind: 'TITLE_PUBMED', ref: '5' }), 'same title + year as accepted PMID 5')
})

test('every PubMed comparison skips the synthetic negative pmids of external articles', () => {
  const joins = FLAG_SQL.match(/JOIN person_article pa ON [^\n]*/g) || []
  assert.equal(joins.length, 2)
  for (const j of joins) assert.match(j, /pa\.pmid > 0/)
})

test('only ACCEPTED records are compared, title flags need a different DOI', () => {
  assert.equal((FLAG_SQL.match(/e\.status = 'ACCEPTED'/g) || []).length, 3)
  assert.match(FLAG_SQL, /o\.status = 'ACCEPTED'/)
  assert.equal((FLAG_SQL.match(/NOT \(/g) || []).length, 2)
})
