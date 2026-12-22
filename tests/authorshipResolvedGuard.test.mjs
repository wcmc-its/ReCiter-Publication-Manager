// #941: accept / assign on a row that is already accepted or assigned is refused before anything is
// written. Runs the real authorshipAction with its I/O modules replaced by in-memory stand-ins.
// Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

const io = globalThis.__guardIo = {}
const io$ = (name) => `(...a) => globalThis.__guardIo.${name}(...a)`
const STUBS = {
  'src/db/sequelize': `export default globalThis.__guardIo.models`,
  'src/db/db': `export default { query: ${io$('query')}, transaction: (fn) => fn('tx') }`,
  'config/local': `export const reciterConfig = { reciter: { reciterUpdateGoldStandardEndpoint: 'http://stub/gs', reciterApiBaseUrl: 'http://stub', adminApiKey: 'x' } }`,
  './person.controller': `export const updatePendingArticleCount = async () => {}`,
  '../externalArticle.controller': `export const addExternalArticle = ${io$('addExternal')}, deleteExternalArticle = ${io$('deleteExternal')}`,
  'src/lib/externalStore': `export const externalStoreMode = () => globalThis.__guardIo.mode, createRecord = ${io$('createRecord')}, transitionRecords = async () => {}, recordsByArticleIds = async () => [], reconcileSupersedeAfterGoldStandard = async () => {}`,
  'src/lib/goldStandardRejections': `export const getRejectedPmidsByCwid = async () => ({}), getKnownPmidsByCwid = async () => ({})`,
  'src/lib/directory': `const f = async () => null; export { f as lookupDirectoryPerson, f as searchDirectoryPeople, f as directoryIdentityPayload, f as directoryConfigured, f as cornellFallback, f as affiliationDeptMatch, f as bylineCampuses }; export const retiredCwidIndex = async () => new Map()`,
  '../analysisRefresh': `export const scheduleAnalysisRefresh = () => {}`,
  'next-auth/jwt': `export const getToken = async () => ({ username: 'cur1001', databaseUser: { userID: 7 }, userRoles: JSON.stringify([{ roleLabel: 'Curator_All' }]) })`,
  '@aws-sdk/client-dynamodb': `export class BatchGetItemCommand { constructor(i) { this.input = i } } export class GetItemCommand {} export class DynamoDBClient { async send(c) { return { Responses: { Identity: c.input.RequestItems.Identity.Keys.filter((k) => !globalThis.__guardIo.noIdentity?.includes(k.uid.S)) } } } }`,
}
registerHooks({
  resolve(spec, ctx, next) {
    // Only the controller's own imports are replaced; libraries resolve as usual.
    if (ctx.parentURL?.endsWith('/authorships.controller.ts')) {
      const stub = STUBS[spec.replace(/^(\.\.\/)+(?=src\/|config\/)/, '')]
      if (stub) return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
    }
    try { return next(spec, ctx) } catch (e) {
      if (spec.startsWith('.') && !/\.[cm]?[jt]s$/.test(spec)) return next(spec + '.ts', ctx)
      throw e
    }
  },
})

// `rows` is the authorship_review table; `writes` records every write that would leave the process.
let rows, writes
const matches = (row, where) => Reflect.ownKeys(where).every((k) => {
  const v = where[k]
  if (v === null || typeof v !== 'object') return row[k] === v
  const [op] = Object.getOwnPropertySymbols(v)
  if (op.description === 'ne') return row[k] !== v[op]
  if (op.description === 'in') return v[op].includes(row[k])
  throw new Error(`unexpected operator ${op.description}`)
})
io.models = {
  AuthorshipReview: {
    belongsTo() {},
    findByPk: async (id) => { const r = rows.find((x) => x.id === id); return r ? { ...r } : null },
    count: async ({ where }) => rows.filter((r) => matches(r, where)).length,
    update: async (patch, { where }) => { writes.push(['row', where.id, patch.status]); Object.assign(rows.find((r) => r.id === where.id), patch) },
  },
  AdminUser: { findOne: async () => ({ userID: 7 }) },
  AdminFeedbackLog: { create: async (r) => { writes.push(['log', r.personIdentifier, r.feedback]) } },
  Person: { findOne: async () => null }, Identity: { findOne: async () => null },
}
io.query = async () => []
io.addExternal = async (uid) => { writes.push(['external', uid]); return { statusCode: 201 } }
io.deleteExternal = async (uid) => { writes.push(['external-delete', uid]); return { statusCode: 200 } }
io.createRecord = async ({ uid }) => { writes.push(['external', uid]); return { status: 201 } }
globalThis.fetch = async (url, init) => {
  const b = JSON.parse(init.body)
  writes.push(['gold', new URL(url).searchParams.get('goldStandardUpdateFlag'), b.uid, b.knownPmids ? 'known' : 'rejected'])
  return { status: 200, text: async () => '' }
}

const { authorshipAction } = await import('../controllers/db/authorships.controller.ts')

const seed = (...given) => {
  io.mode = 'reciter'
  writes = []
  rows = given.map((r, i) => ({
    id: i + 1, source: 'pubmed', pmid: 1001, status: 'open', resolution_cwid: null, single_candidate: true,
    top_cwid: 'aaa1001', top_name: 'Ada Example', candidate_cwids_json: null, note: null, ...r,
  }))
}
const act = async (body) => {
  const out = { status: 200 }
  const res = { status(s) { out.status = s; return res }, send(b) { out.body = b; return res }, json(b) { out.body = b; return res } }
  await authorshipAction({ body: { id: 1, ...body }, headers: {}, cookies: {} }, res)
  return out
}
const assignTo = (cwid) => act({ action: 'assign', cwid, confirmOffCandidate: 'true', confirmNoIdentity: 'true', force: 'true' })

for (const status of ['accepted', 'assigned']) {
  for (const [lane, row, mode] of [
    ['pubmed', {}, 'reciter'],
    ['scopus', { source: 'scopus', pmid: null, external_id: '9001' }, 'reciter'],
    ['scopus (mysql store)', { source: 'scopus', pmid: null, external_id: '9001' }, 'mysql'],
  ]) {
    test(`assign and accept on an ${status} ${lane} row are refused and write nothing`, async () => {
      seed({ ...row, status, resolution_cwid: 'aaa1001' })
      io.mode = mode
      const before = structuredClone(rows)
      for (const out of [await assignTo('bbb2002'), await act({ action: 'accept' }), await act({ action: 'accept', force: 'true' })]) {
        assert.equal(out.status, 409)
        assert.equal(out.body.code, 'ALREADY_RESOLVED')
        assert.match(out.body.message, /aaa1001.*Reopen it first/)
      }
      assert.deepEqual(writes, [])
      assert.deepEqual(rows, before)
    })
  }
}

test('an open row still takes an accept, and an assign', async () => {
  seed({})
  assert.equal((await act({ action: 'accept' })).status, 200)
  assert.deepEqual(writes, [['gold', 'UPDATE', 'aaa1001', 'known'], ['row', 1, 'accepted'], ['log', 'aaa1001', 'ACCEPTED']])
  seed({ top_cwid: null })
  assert.equal((await assignTo('bbb2002')).status, 200)
  assert.deepEqual([rows[0].status, rows[0].resolution_cwid], ['assigned', 'bbb2002'])
})

test('dismissed, rejected and snoozed rows can still be assigned: nobody holds the paper through them', async () => {
  for (const status of ['dismissed', 'rejected', 'snoozed']) {
    seed({ status })
    assert.equal((await assignTo('bbb2002')).status, 200, status)
    assert.equal(rows[0].resolution_cwid, 'bbb2002')
  }
})

test('reopen then assign moves the paper: the first person is undone, the second written', async () => {
  seed({ status: 'accepted', resolution_cwid: 'aaa1001' })
  assert.equal((await assignTo('bbb2002')).status, 409)
  assert.equal((await act({ action: 'reopen' })).status, 200)
  assert.equal((await assignTo('bbb2002')).status, 200)
  assert.deepEqual(writes.filter((w) => w[0] === 'gold' && w[3] === 'known'),
    [['gold', 'DELETE', 'aaa1001', 'known'], ['gold', 'UPDATE', 'bbb2002', 'known']])
  assert.deepEqual([rows[0].status, rows[0].resolution_cwid], ['assigned', 'bbb2002'])
})

test('a co-author row closed by the same accept can be assigned while its holder has the paper elsewhere', async () => {
  seed({ status: 'accepted', resolution_cwid: 'aaa1001' }, { status: 'assigned', resolution_cwid: 'aaa1001' })
  assert.equal((await assignTo('bbb2002')).status, 200)
  // Row 2 is now the only thing accounting for aaa1001, so it is guarded.
  assert.equal((await act({ id: 2, action: 'assign', cwid: 'ccc3003', confirmOffCandidate: 'true' })).status, 409)
  // Another person's row on the paper, or another paper of the holder's, does not count.
  seed({ status: 'accepted', resolution_cwid: 'aaa1001' }, { status: 'accepted', resolution_cwid: 'ddd4004' },
    { pmid: 1002, status: 'accepted', resolution_cwid: 'aaa1001' }, { status: 'dismissed', resolution_cwid: 'aaa1001' })
  assert.equal((await assignTo('bbb2002')).status, 409)
  assert.deepEqual(writes, [])
})

// Reject and its undo leave out Cornell directory people ReCiter has no identity for, and nobody else.
for (const [name, noIdentity, want] of [
  ['a directory person without an identity is left out', ['dir1'], ['aaa1001', 'bbb2002']],
  ['a directory person with an identity is not', [], ['aaa1001', 'bbb2002', 'dir1']],
  ['a roster person without an identity is not', ['bbb2002', 'dir1'], ['aaa1001', 'bbb2002']],
]) {
  test(`reject on a pick-one row: ${name}`, async (t) => {
    t.after(() => { io.noIdentity = undefined })
    seed({ single_candidate: false, candidate_cwids_json: JSON.stringify(
      [{ cwid: 'aaa1001' }, { cwid: 'bbb2002' }, { cwid: 'dir1', directory_only: true }]) })
    io.noIdentity = noIdentity
    const gold = (flag) => writes.filter((w) => w[0] === 'gold' && w[1] === flag).map((w) => w[2])
    assert.equal((await act({ action: 'reject' })).status, 200)
    assert.equal(rows[0].status, 'rejected')
    assert.deepEqual(gold('UPDATE'), want)
    assert.deepEqual(writes.filter((w) => w[0] === 'log').map((w) => w[1]), want)
    assert.equal((await act({ action: 'reopen' })).status, 200)
    assert.deepEqual(gold('DELETE'), want)
  })
}
