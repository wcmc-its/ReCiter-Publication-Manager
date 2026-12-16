// Unit tests for src/lib/manuallyAdded.ts ("All manually added" report). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'

const { groupFlags, flagText, FLAG_SQL, FLAGS_AS_OF_SQL } = await import('../src/lib/manuallyAddedFlags.ts')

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

test('flags come from the nightly table, only for records still ACCEPTED and not yet checked', () => {
  assert.match(FLAG_SQL, /FROM external_record_flag f/)
  assert.match(FLAG_SQL, /e\.status = 'ACCEPTED' AND e\.verified_at IS NULL/)
  assert.match(FLAGS_AS_OF_SQL, /MAX\(computed_at\)/)
})
