// Unit tests for src/utils/authorshipSlots.ts (/authorships stubs). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { stubsAfter, displayIds, slotAbove, mergeInPlace } from '../src/utils/authorshipSlots.ts'

const stub = (id, afterId) => ({ id, afterId, height: 80, label: '', row: { id }, canUndo: true })
const rows = (...ids) => ids.map((id) => ({ id }))

test('a stub stays in the slot its row left', () => {
    // rows 1 2 3 4, row 2 acted on
    assert.deepEqual(displayIds([1, 3, 4], [stub(2, 1)]), [1, 2, 3, 4])
    // first row acted on
    assert.deepEqual(displayIds([2, 3], [stub(1, null)]), [1, 2, 3])
    // last row acted on, then a refill appended 5: the stub stays above the new row
    assert.deepEqual(displayIds([1, 2, 5], [stub(3, 2)]), [1, 2, 3, 5])
})

test('working down the list: each stub follows the one above it', () => {
    let live = [1, 2, 3, 4], stubs = []
    for (const id of [1, 2, 3]) {
        stubs = [...stubs, stub(id, slotAbove(id, live, stubs))]
        live = live.filter((x) => x !== id)
    }
    assert.deepEqual(stubs.map((s) => s.afterId), [null, 1, 2])
    assert.deepEqual(displayIds(live, stubs), [1, 2, 3, 4])
    assert.deepEqual(stubsAfter(live, stubs).get(null).map((s) => s.id), [1, 2, 3])
})

test('a row that is back in the list hides its stub; an orphaned stub is not shown', () => {
    assert.deepEqual(displayIds([1, 2, 3], [stub(2, 1)]), [1, 2, 3])
    assert.deepEqual(displayIds([3], [stub(2, 99)]), [3])
    // a cycle cannot loop forever
    assert.deepEqual(displayIds([1], [stub(2, 3), stub(3, 2)]), [1])
})

test('mergeInPlace keeps what is on screen where it is', () => {
    // server order differs from screen order: screen order wins, new rows go last
    assert.deepEqual(mergeInPlace(rows(3, 1, 2), [], rows(1, 2, 3, 4)).map((r) => r.id), [3, 1, 2, 4])
    // a failed action's row comes back into its stub's slot, not the end
    assert.deepEqual(mergeInPlace(rows(1, 3), [stub(2, 1)], rows(1, 2, 3)).map((r) => r.id), [1, 2, 3])
    // a row the server no longer returns is dropped
    assert.deepEqual(mergeInPlace(rows(1, 2, 3), [], rows(1, 3)).map((r) => r.id), [1, 3])
    // the fetched copy is the one kept
    const fresh = { id: 1, v: 'new' }
    assert.equal(mergeInPlace([{ id: 1, v: 'old' }], [], [fresh])[0], fresh)
})
