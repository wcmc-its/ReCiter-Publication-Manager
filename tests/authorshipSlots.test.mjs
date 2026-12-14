// Unit tests for src/utils/authorshipSlots.ts (/authorships silent refresh). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeInPlace } from '../src/utils/authorshipSlots.ts'

const rows = (...ids) => ids.map((id) => ({ id }))

test('mergeInPlace keeps what is on screen where it is', () => {
    // server order differs from screen order: screen order wins, new rows go last
    assert.deepEqual(mergeInPlace(rows(3, 1, 2), rows(1, 2, 3, 4)).map((r) => r.id), [3, 1, 2, 4])
    // a row the server no longer returns is dropped
    assert.deepEqual(mergeInPlace(rows(1, 2, 3), rows(1, 3)).map((r) => r.id), [1, 3])
    // the fetched copy is the one kept
    const fresh = { id: 1, v: 'new' }
    assert.equal(mergeInPlace([{ id: 1, v: 'old' }], [fresh])[0], fresh)
})
