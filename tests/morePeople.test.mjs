// "Find more people" (src/lib/morePeople.ts): the lookup branch's read, its order and reasons, and
// the row controls around it. Every name and id is invented. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

// morePeople.ts imports nicknames without an extension, as Next resolves it; let node do the same.
registerHooks({
    resolve(spec, ctx, next) {
        try { return next(spec, ctx) } catch (e) {
            if (spec.startsWith('.') && !/\.[cm]?[jt]s$/.test(spec)) return next(spec + '.ts', ctx)
            throw e
        }
    },
})
const { findMorePeople, similarFirst, heldJsonById, heldPeople, moreMatches } = await import('../src/lib/morePeople.ts')
const { findMoreLabel, rejectAction } = await import('../src/utils/authorshipRow.ts')

const noColumn = () => Object.assign(new Error('Unknown column'), { original: { errno: 1054 } })
// Answers each SELECT from its table; `held` may be an Error to throw.
const db = ({ held = null, reviewed = [], person = [], identity = [], papers = [], slowScan = false } = {}) => {
    const sent = []
    const query = async (sql, replacements) => {
        sent.push({ sql, replacements })
        assert.match(sql, /^(SET STATEMENT max_statement_time = 2 FOR )?SELECT /)
        if (sql.includes('held_candidates_json')) {
            if (held instanceof Error) throw held
            return replacements.ids.map((id) => ({ id, held_candidates_json: held && JSON.stringify(held) }))
        }
        if (sql.includes('FROM authorship_review')) return reviewed
        if (sql.includes('FROM person_article')) {
            if (!replacements.ids && slowScan) throw new Error('Query execution was interrupted (max_statement_time exceeded)')
            return papers.filter((p) => replacements.surnames.some((x) => x.toLowerCase() === p.last.toLowerCase())
                && (!replacements.ids || replacements.ids.includes(p.id.toLowerCase())))
        }
        if (sql.includes('FROM person ')) return person
        if (sql.includes('FROM identity ')) return identity
        throw new Error('unexpected query: ' + sql)
    }
    return { query, sent }
}
const someone = (id, first, last, extra = {}) => ({ id, first, middle: null, last, ...extra })
const row = { id: 7, wcm_author: 'Larry Q Quillfeather' }
const brief = (people) => people.map((p) => [p.id, p.reason])

test('order: accepted papers, then nicknames, then held people, each once and nobody from the card', async () => {
    const { query } = db({
        held: [
            { cwid: 'zzh0001', name: 'Lars Quillfeather', held_reason: 'prefix', name_score: 1.2 },
            { cwid: 'ZZP0001', name: 'Larry M Quillfeather', held_reason: 'middle_differs', name_score: 1.1 },
            { cwid: 'zzn0001', name: 'Lawrence Quillfeather', held_reason: 'nickname', name_score: 0.2 },
            { cwid: 'zzc0001', name: 'Lena Quillfeather', held_reason: 'first_differs', name_score: -2 },
            { cwid: 'zzh0002', name: 'Lena Quillfeather', held_reason: 'first_differs', name_score: -2.6 },
        ],
        person: [
            someone('zzp0001', 'Larry', 'Quillfeather'), someone('zzp0002', 'Larry', 'Quillfeather'),
            someone('zzn0001', 'Lawrence', 'Quillfeather'), someone('zzn0002', 'Laurence', 'Quillfeather'),
            someone('zzc0002', 'Lawrence', 'Quillfeather'), someone('zzx0001', 'Ottoline', 'Quillfeather'),
        ],
        papers: [
            { id: 'zzp0001', pmid: 1, doi: null, first: 'Larry M', last: 'Quillfeather' },
            { id: 'zzp0002', pmid: 2, doi: null, first: 'Larry', last: 'Quillfeather' },
            { id: 'zzp0002', pmid: 3, doi: null, first: 'Larry', last: 'Quillfeather' },
        ],
    })
    assert.deepEqual(brief(await findMorePeople(row, ['zzc0001', 'ZZC0002'], query)), [
        ['zzp0002', 'Published as Larry Quillfeather on 2 papers'],
        ['zzp0001', 'Published as Larry Quillfeather on 1 paper · Middle initial differs'],
        ['zzn0001', 'Larry is a short form of Lawrence'],
        ['zzn0002', 'Larry is a short form of Laurence'],
        ['zzh0001', 'First name only starts the same'],
        ['zzh0002', 'Different first name'],
    ])
})

test('a paper in both tables, or decided on two sources, counts once', async () => {
    const { query } = db({
        person: [someone('zzp0001', 'Larry', 'Quillfeather')],
        papers: [{ id: 'zzp0001', pmid: 1, doi: '10.9/A', first: 'Larry', last: 'Quillfeather' }],
        reviewed: [
            { id: 'zzp0001', wcm_author: 'Larry Quillfeather', pmid: 1, doi: null, source: 'pubmed' },
            { id: 'ZZP0001', wcm_author: 'Larry Q. Quillfeather', pmid: null, doi: '10.9/a', source: 'scopus', external_id: '5' },
            { id: 'zzp0001', wcm_author: 'Larry Quillfeather', pmid: null, doi: '10.9/b', source: 'scopus', external_id: '6' },
            { id: 'zzp0001', wcm_author: 'Larry Quillfeather', pmid: null, doi: '10.9/b', source: 'openalex', external_id: 'W6' },
            { id: 'zzp0001', wcm_author: 'Larry Quillfeather', pmid: null, doi: null, source: 'openalex', external_id: 'W7' },
            { id: 'zzp0001', wcm_author: 'Larryn Quillfeather', pmid: 8, doi: null, source: 'pubmed' },
        ],
    })
    assert.deepEqual(brief(await findMorePeople(row, [], query)), [['zzp0001', 'Published as Larry Quillfeather on 3 papers']])
})

test('someone who publishes under another surname is found from decided rows, with all their papers', async () => {
    const { query } = db({
        person: [someone('zzp0009', 'Larry', 'Oldname')],
        papers: [{ id: 'zzp0009', pmid: 4, doi: null, first: 'Larry', last: 'Quillfeather' }],
        reviewed: [{ id: 'zzp0009', wcm_author: 'Larry Quillfeather', pmid: 5, doi: null, source: 'pubmed' }],
    })
    assert.deepEqual(brief(await findMorePeople(row, [], query)), [['zzp0009', 'Published as Larry Quillfeather on 2 papers']])
})

test('surnames of several words: the longest one somebody published under decides', async () => {
    const { query } = db({
        person: [someone('zzd0001', 'Ana', 'De La Quill'), someone('zzd0002', 'Ana', 'Quill')],
        papers: [{ id: 'zzd0002', pmid: 2, doi: null, first: 'Ana', last: 'Quill' }],
        reviewed: [{ id: 'zzd0001', wcm_author: 'Ana M. De La Quill', pmid: 1, doi: null, source: 'pubmed' }],
    })
    assert.deepEqual(brief(await findMorePeople({ id: 1, wcm_author: 'Ana De La Quill' }, [], query)),
        [['zzd0001', 'Published as Ana De La Quill on 1 paper']])
})

test('every held reason has plain words, an unknown one included; duplicates and bad ids are dropped', async () => {
    const reasons = ['middle_differs', 'middle_unknown', 'prefix', 'spelling', 'nickname', 'first_differs', 'something_new']
    const held = reasons.map((held_reason, i) => ({ cwid: `zzh000${i}`, name: `Person ${i}`, held_reason }))
    const { query } = db({ held: [...held, held[0], { cwid: 'site_0001' }, null, 'zzh0001'] })
    const people = await findMorePeople(row, [], query)
    assert.deepEqual(people.map((p) => p.reason), ['Middle initial differs', 'No middle name on file to compare',
        'First name only starts the same', 'First name is spelled differently', 'One first name is a nickname for the other',
        'Different first name', 'Name does not fully match'])
})

test('validation-site ids are never listed', async () => {
    const { query } = db({ person: [someone('site_0001', 'Lawrence', 'Quillfeather')] })
    assert.deepEqual(await findMorePeople(row, [], query), [])
})

test('a byline of initials, or none at all, lists only held people and reads nothing by name', async () => {
    for (const wcm_author of ['L Quillfeather', 'Quillfeather', '', null]) {
        const { query, sent } = db({ held: [{ cwid: 'zzh0001', name: 'Lena Quillfeather', held_reason: 'first_differs' }] })
        assert.deepEqual(brief(await findMorePeople({ id: 1, wcm_author }, [], query)), [['zzh0001', 'Different first name']])
        assert.ok(!sent.some((q) => /wcm_author LIKE|FROM person_article/.test(q.sql)))
        assert.deepEqual(sent.find((q) => q.sql.includes('FROM person ')).replacements, { surnames: [null], ids: ['zzh0001'] })
    }
})

test('without the held_candidates_json column nobody was held and the rest still works', async () => {
    const { query } = db({ held: noColumn(), person: [someone('zzn0001', 'Lawrence', 'Quillfeather')] })
    assert.deepEqual(await heldJsonById(query, [7]), {})
    assert.deepEqual(brief(await findMorePeople(row, [], query)), [['zzn0001', 'Larry is a short form of Lawrence']])
    // A model attribute for a missing column would break every query on the table.
    assert.doesNotMatch(readFileSync(new URL('../src/db/models/AuthorshipReview.ts', import.meta.url), 'utf8'), /held_candidates_json/)
})

test('any other database error is not read as "nobody was held"', async () => {
    const { query } = db({ held: Object.assign(new Error('gone'), { original: { errno: 2013 } }) })
    await assert.rejects(heldJsonById(query, [7]), /gone/)
    await assert.rejects(findMorePeople(row, [], query), /gone/)
})

test('heldPeople: null, [], malformed, and someone already on the card', () => {
    for (const json of [null, undefined, '', '[]', '{', '{}', 'null']) assert.deepEqual(heldPeople(json, []), [])
    assert.deepEqual(heldPeople(JSON.stringify([{ cwid: 'ZZH0001' }, { cwid: 'zzh0002' }]), ['zzh0001']).map((h) => h.cwid), ['zzh0002'])
})

test('moreMatches: the lookup result shape; a retired id is not a second copy of its successor', async () => {
    const { query } = db({
        held: [
            { cwid: 'zzh0001', name: 'Lena Quillfeather', dept: 'Botany', person_type: 'Cornell Academic', campus: 'cornell-ithaca', held_reason: 'first_differs' },
            { cwid: 'zzh0002', name: 'Lena B Quillfeather', held_reason: 'first_differs' },
            { cwid: 'zzh0003', name: 'Lou Quillfeather', held_reason: 'first_differs' },
        ],
        person: [someone('zzh0003', 'Lou', 'Quillfeather', { dept: 'Unit', org: 'Example Hospital', title: 'Fellow' })],
        identity: [someone('zzh0003', 'Lou', 'Quillfeather', { dept: 'Zoology' })],
    })
    const people = await findMorePeople(row, [], query)
    const got = moreMatches(people, [], new Set(['zzh0001']), new Map([['zzh0002', 'ZZH0001'], ['zzh0003', null]]))
    assert.deepEqual(got.map((m) => m.id), ['zzh0001', 'zzh0003'])
    assert.deepEqual(got[0], {
        id: 'zzh0001', source: 'cornell', name: 'Lena Quillfeather', reason: 'Different first name', title: null, dept: 'Botany',
        depts: ['Botany'], primaryOrg: '—', personTypes: ['Cornell Academic'], hasIdentity: true, retiredCwid: false, supersededBy: null,
    })
    assert.deepEqual([got[1].dept, got[1].title, got[1].primaryOrg, got[1].retiredCwid, got[1].hasIdentity], ['Zoology', 'Fellow', 'Example Hospital', true, false])
})

test('✕, N and bulk Reject dismiss a row that suggests nobody', () => {
    assert.equal(rejectAction({ top_cwid: 'zzp0001' }), 'reject')
    for (const top_cwid of [null, undefined, '']) assert.equal(rejectAction({ top_cwid }), 'dismiss')
    const page = readFileSync(new URL('../src/components/elements/Authorships/AuthorshipsTabs.tsx', import.meta.url), 'utf8')
    assert.match(page, /onAction\(rejectAction\(r\)\)/)                    // ✕
    assert.match(page, /doAction\?\.\(row, rejectAction\(row\)\)/)         // N
    assert.match(page, /doActionAsync\(row, rejectAction\(row\)\)/)        // bulk
})

test('findMoreLabel', () => {
    assert.deepEqual([undefined, null, 0, 1, 3].map(findMoreLabel),
        ['Find more people', 'Find more people', 'Find more people', 'Show 1 possible person', 'Show 3 possible people'])
})

test('similar first names on accepted papers are listed, also when the surname on file is another', async () => {
    const data = {
        person: [someone('zze0001', 'Eduard', 'Quillfeathre'), someone('zze0002', 'Edward', 'Quillfeather')],
        papers: [
            { id: 'zze0001', pmid: 1, doi: null, first: 'Ed', last: 'Quillfeather' },
            { id: 'zze0002', pmid: 2, doi: null, first: 'Ed', last: 'Quillfeather' },
            { id: 'zze0002', pmid: 3, doi: null, first: 'Ed', last: 'Quillfeather' },
            { id: 'zze0003', pmid: 4, doi: null, first: 'Elspeth', last: 'Quillfeather' },
            { id: 'zze0004', pmid: 5, doi: null, first: 'E', last: 'Quillfeather' },
        ],
    }
    const { query } = db(data)
    assert.deepEqual(brief(await findMorePeople({ id: 7, wcm_author: 'Eduard Quillfeather' }, [], query)), [
        ['zze0002', 'Published as Ed Quillfeather on 2 papers'],
        ['zze0001', 'Published as Ed Quillfeather on 1 paper'],
    ])
    // The scan cut off: whoever has the surname on file is still found.
    data.person.shift()
    assert.deepEqual(brief(await findMorePeople({ id: 7, wcm_author: 'Eduard Quillfeather' }, [], db({ ...data, slowScan: true }).query)), [
        ['zze0002', 'Published as Ed Quillfeather on 2 papers'],
    ])
    for (const [a, b, same] of [['eduard', 'edward', true], ['ed', 'edward', true], ['larry', 'lawrence', true],
        ['maria', 'marie', true], ['jane', 'jade', false], ['e', 'edward', false], ['anna', 'anna', false], ['eduard', 'elspeth', false]])
        assert.equal(similarFirst(a, b), same, `${a} / ${b}`)
})
