// The nickname list copied from ReCiterDB, and the wording built on it. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { NICKNAMES, nicknameReason, nicknamesOf } from '../src/lib/nicknames.ts'

test('NICKNAMES is the list ReCiterDB update/name_score.py holds', () => {
    // SHA-256 of the groups joined by "\n", UTF-8, in their order. ReCiterDB checks the same
    // digest: hashlib.sha256("\n".join(NICKNAMES).encode()).hexdigest()
    assert.equal(createHash('sha256').update(NICKNAMES.join('\n'), 'utf8').digest('hex'),
        'eb30c64eb5a0542bd09b234478707473bc3f1ddd802f2d528168a36a84f3a91b')
})

test('nicknamesOf: every group a name is in, without the name itself', () => {
    assert.deepEqual([...nicknamesOf('Ted')].sort(), ['ed', 'eddie', 'edward', 'theo', 'theodore'])
    assert.equal(nicknamesOf('Zebulon').size, 0)
    assert.equal(nicknamesOf('').size, 0)
})

test('nicknameReason claims a short form only where it is one', () => {
    assert.equal(nicknameReason('Larry', 'Lawrence'), 'Larry is a short form of Lawrence')
    assert.equal(nicknameReason('Lawrence', 'Larry'), 'Larry is a short form of Lawrence')
    assert.equal(nicknameReason('Jon', 'Jonathan'), 'Jon is a short form of Jonathan')
    for (const [a, b] of [['Jon', 'John'], ['Johnny', 'John'], ['Geoff', 'Jeffrey'], ['Kathryn', 'Katherine'], ['Bob', 'Rob'],
        ['Steven', 'Stephen'], ['Alan', 'Allen'], ['Lisa', 'Elizabeth']]) {
        assert.equal(nicknameReason(a, b), `${a} and ${b} can be the same name`)
    }
})
