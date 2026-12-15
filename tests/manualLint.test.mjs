// Unit tests for src/lib/manualLint.ts (Manual entries review queue). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'

const { manualLint } = await import('../src/lib/manualLint.ts')

const clean = {
  title: 'Outcomes of liver transplantation in older adults',
  journalOrVenue: 'Hepatology',
  pubDate: '2021-04',
  authors: ['Smith J', 'Albert P'],
  targetAuthorIndex: 1,
}
const texts = (r) => manualLint({ ...clean, ...r }).map((i) => i.text)

test('a well-formed record has no issues', () => {
  assert.deepEqual(manualLint(clean), [])
})

test('title casing', () => {
  assert.deepEqual(texts({ title: 'OUTCOMES OF LIVER TRANSPLANTATION' }), ['Title is all capitals'])
  assert.deepEqual(texts({ title: 'outcomes of liver transplantation' }), ['Title is all lowercase'])
  assert.deepEqual(texts({ title: 'HIV' }), []) // too short to judge
})

test('a pasted citation in the title or journal', () => {
  assert.ok(texts({ title: 'Outcomes of liver transplantation. Hepatology. 2019;12(3):45-67' }).includes('Title contains citation details'))
  assert.ok(texts({ title: 'Outcomes of liver transplantation doi:10.1002/hep.12345' }).includes('Title contains a DOI'))
  assert.deepEqual(texts({ journalOrVenue: 'Hepatology 2019 vol 12' }), ['Journal contains a year or volume'])
  assert.deepEqual(texts({ title: 'x'.repeat(301) }), ['Title is all lowercase', 'Title is over 300 characters'])
})

test('missing year and author problems', () => {
  assert.deepEqual(texts({ pubDate: null }), ['No year'])
  assert.deepEqual(texts({ authors: [], targetAuthorIndex: null }), ['No authors'])
  assert.deepEqual(texts({ authors: ['Smith J, Jones K, Albert P'], targetAuthorIndex: 0 }), ['Author list looks unsplit'])
  assert.deepEqual(texts({ authors: ['Smith J and Albert P'], targetAuthorIndex: 0 }), ['Author list looks unsplit'])
  assert.deepEqual(texts({ targetAuthorIndex: null }), ['Person not marked in the author list'])
  assert.deepEqual(texts({ authors: ['Albert P Smith J Jones K'], targetAuthorIndex: 0 }), ['Author list looks unsplit']) // as stored after parsing
  assert.deepEqual(texts({ authors: ['Albert, Paul'], targetAuthorIndex: 0 }), []) // one "Last, First" is fine
  assert.deepEqual(texts({ authors: ['Paul J. Albert'], targetAuthorIndex: 0 }), [])
})

test('a year in a conference venue is normal', () => {
  assert.deepEqual(texts({ journalOrVenue: 'AMIA 2023 Annual Symposium Proceedings' }), [])
  assert.deepEqual(texts({ journalOrVenue: 'MICCAI 2021 Workshop' }), [])
  assert.deepEqual(texts({ journalOrVenue: 'Proceedings 2020 vol 3' }), ['Journal contains a year or volume'])
})
