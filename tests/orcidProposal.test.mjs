// Route tests for /api/db/authorships/orcid-proposal ("Send to Scholars"), run against the real
// handler with an in-memory reciterdb. Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(spec, ctx, next) {
    try { return next(spec, ctx) } catch (e) {
      if (spec.startsWith('.') && !/\.[cm]?[jt]s$/.test(spec)) return next(spec + '.ts', ctx)
      throw e
    }
  },
})
const { createOrcidProposalHandler, proposalState, normOrcid, proposalFlagOn } = await import('../src/lib/orcidProposal.ts')

const ID = '0000-0002-1825-0097' // ORCID's documented example iD (a fictional person)
const ID2 = '0000-0002-1694-233X'
const roles = (...labels) => JSON.stringify(labels.map((roleLabel) => ({ roleLabel })))
const curator = (cwid = 'cur1001', label = 'Curator_All') => ({ username: cwid, actor: { personIdentifier: cwid }, userRoles: roles(label) })

// An in-memory reciterdb: rpm_orcid_proposal with its PK and UNIQUE(orcid), plus the two read-only tables.
function db() {
  const proposals = [], decisions = [], scholarActive = []
  const dup = () => Object.assign(new Error('dup'), { original: { errno: 1062, code: 'ER_DUP_ENTRY' } })
  const store = {
    async facts(cwid, orcid) {
      return {
        proposal: proposals.find((p) => p.orcid === orcid) ?? null,
        decisions: decisions.filter((d) => d.cwid === cwid || d.orcid === orcid),
        scholarActive: scholarActive.filter((r) => r.cwid === cwid || r.orcid === orcid),
      }
    },
    async insert(row) {
      if (proposals.some((p) => p.orcid === row.orcid || (p.cwid === row.cwid && p.orcid === row.orcid))) throw dup()
      proposals.push({ ...row })
    },
    async refresh(cwid, orcid, v) { Object.assign(proposals.find((p) => p.cwid === cwid && p.orcid === orcid), v) },
    async replace(old, row) {
      const i = proposals.findIndex((p) => p.cwid === old && p.orcid === row.orcid)
      if (i >= 0) proposals.splice(i, 1)
      await store.insert(row)
    },
    async remove(cwid, orcid) {
      const i = proposals.findIndex((p) => p.cwid === cwid && p.orcid === orcid)
      if (i >= 0) proposals.splice(i, 1)
    },
    async personName(cwid) { return cwid === 'tst4001' ? 'Test Person' : null },
  }
  return { store, proposals, decisions, scholarActive }
}

function harness({ token = curator(), env = { ORCID_PROPOSAL: 'on' }, store, subject, clock } = {}) {
  const d = db()
  const logs = []
  let t = Date.parse('2026-12-10T15:00:00Z')
  const handle = createOrcidProposalHandler({
    env,
    token: async () => token,
    store: store ?? d.store,
    subject: subject ?? (async (cwid) => (cwid === 'tst4001'
      ? { name: 'Test Person', title: 'Research Associate', department: 'Example Lab' }
      : { name: `Person ${cwid}`, title: null, department: null })),
    now: clock ?? (() => new Date((t += 60_000))),
    log: (m) => logs.push(m),
  })
  const call = async (method, data) => {
    const out = { code: 0, body: undefined }
    const res = { status(c) { out.code = c; return res }, json(b) { out.body = b; return res } }
    await handle(method === 'GET' ? { method, query: data } : { method, body: data }, res)
    return out
  }
  return { ...d, call, logs }
}

test('flag: off or unset is 404 for every method, before the session is read', async () => {
  for (const env of [{}, { ORCID_PROPOSAL: 'off' }, { ORCID_PROPOSAL: '' }]) {
    const h = harness({ env, token: null })
    for (const m of ['GET', 'POST', 'DELETE']) assert.equal((await h.call(m, { cwid: 'tst4001', orcid: ID })).code, 404)
  }
  assert.equal(proposalFlagOn({ ORCID_PROPOSAL: ' ON ' }), true)
})

test('refused: no session 401, non-curator 403', async () => {
  assert.equal((await harness({ token: null }).call('POST', { cwid: 'tst4001', orcid: ID })).code, 401)
  for (const label of ['Reporter_All', 'Curator_Self', 'Curator_Department']) {
    assert.equal((await harness({ token: curator('cur1001', label) }).call('POST', { cwid: 'tst4001', orcid: ID })).code, 403, label)
  }
  assert.equal((await harness({ token: curator('su1001', 'Superuser') }).call('POST', { cwid: 'tst4001', orcid: ID, pmid: 12345678 })).code, 201)
})

test('refused: bad iD shape or check digit, bad cwid, bad pmid', async () => {
  const h = harness()
  for (const orcid of ['0000-0002-1825-0098', '0000-0002-1825-009', '0000000218250097', 'x', null]) {
    assert.equal((await h.call('POST', { cwid: 'tst4001', orcid })).code, 400, String(orcid))
  }
  assert.equal((await h.call('POST', { cwid: 'a b', orcid: ID })).code, 400)
  assert.equal((await h.call('POST', { cwid: 'a'.repeat(33), orcid: ID })).code, 400)
  assert.equal((await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 'abc' })).code, 400)
  assert.equal(h.proposals.length, 0)
  assert.equal(normOrcid('https://orcid.org/0000-0002-1694-233x'), ID2)
})

test('send fills the snapshot on the server and stores the canonical forms', async () => {
  const h = harness({ token: curator('PAA2013') })
  const r = await h.call('POST', { cwid: ' TST4001 ', orcid: ID, pmid: '12345678', subject_name: 'ignored' })
  assert.equal(r.code, 201)
  assert.equal(r.body.state, 'sent')
  assert.deepEqual({ ...h.proposals[0], proposed_at: undefined }, {
    cwid: 'tst4001', orcid: ID, pmid: 12345678,
    subject_name: 'Test Person', subject_title: 'Research Associate', subject_department: 'Example Lab',
    proposed_by: 'paa2013', proposed_at: undefined,
  })
  const g = await h.call('GET', { cwid: 'tst4001', orcid: ID })
  assert.equal(g.code, 200)
  assert.equal(g.body.state, 'sent')
  assert.equal(g.body.proposedBy, 'paa2013')
})

test('repeat sends are idempotent; the latest PMID and curator win, the snapshot stays', async () => {
  const h = harness()
  await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 1 })
  const first = h.proposals[0].proposed_at
  const h2 = await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 2 })
  assert.equal(h2.code, 200)
  assert.equal(h.proposals.length, 1)
  assert.equal(h.proposals[0].pmid, 2)
  assert.ok(h.proposals[0].proposed_at > first)
  assert.equal(h.proposals[0].subject_name, 'Test Person')
})

test('a second cwid for the same iD gets 409 while the first is open or confirmed', async () => {
  const h = harness()
  await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 1 })
  const r = await h.call('POST', { cwid: 'xyz9001', orcid: ID, pmid: 1 })
  assert.equal(r.code, 409)
  assert.equal(r.body.state, 'sent_other')
  assert.equal(r.body.otherCwid, 'tst4001')
  assert.equal((await h.call('GET', { cwid: 'xyz9001', orcid: ID })).body.otherName, 'Test Person')
  h.decisions.push({ cwid: 'tst4001', orcid: ID, status: 'confirmed', decided_at: '2026-12-11 02:00:00', decided_by: 'sup1' })
  assert.equal((await h.call('POST', { cwid: 'xyz9001', orcid: ID })).body.state, 'held_other')
  assert.equal(h.proposals.length, 1)
})

test('a dismissed iD can be sent for a different cwid (replacing), never again for the same one', async () => {
  const h = harness()
  await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 1 })
  h.decisions.push({ cwid: 'tst4001', orcid: ID, status: 'dismissed', decided_at: '2026-12-11 02:00:00', decided_by: 'sup1' })
  const same = await h.call('POST', { cwid: 'tst4001', orcid: ID, pmid: 1 })
  assert.equal(same.code, 409)
  assert.equal(same.body.state, 'dismissed')
  const g = await h.call('GET', { cwid: 'tst4001', orcid: ID })
  assert.equal(g.body.state, 'dismissed')
  assert.equal(g.body.name, 'Test Person')
  assert.equal((await h.call('GET', { cwid: 'xyz9001', orcid: ID })).body.state, 'none')
  const other = await h.call('POST', { cwid: 'xyz9001', orcid: ID, pmid: 7 })
  assert.equal(other.code, 201)
  assert.deepEqual(h.proposals.map((p) => [p.cwid, p.pmid]), [['xyz9001', 7]])
})

test('withdraw while undecided; refused once Scholars decided; 404 when there is nothing to withdraw', async () => {
  const h = harness()
  assert.equal((await h.call('DELETE', { cwid: 'tst4001', orcid: ID })).code, 404)
  await h.call('POST', { cwid: 'tst4001', orcid: ID })
  assert.equal((await h.call('DELETE', { cwid: 'xyz9001', orcid: ID })).code, 404) // someone else's
  assert.equal((await h.call('DELETE', { cwid: 'tst4001', orcid: ID })).code, 200)
  assert.equal(h.proposals.length, 0)

  for (const decide of [
    (x) => x.decisions.push({ cwid: 'tst4001', orcid: ID, status: 'confirmed', decided_at: '2026-12-11 02:00:00', decided_by: null }),
    (x) => x.decisions.push({ cwid: 'tst4001', orcid: ID, status: 'dismissed', decided_at: '2026-12-11 02:00:00', decided_by: null }),
    (x) => x.scholarActive.push({ cwid: 'tst4001', orcid: ID }),
  ]) {
    const k = harness()
    await k.call('POST', { cwid: 'tst4001', orcid: ID })
    decide(k)
    assert.equal((await k.call('DELETE', { cwid: 'tst4001', orcid: ID })).code, 409)
    assert.equal(k.proposals.length, 1)
  }
})

test('an undecided proposal stays withdrawable when Scholars has something else on file', async () => {
  for (const [label, change, shows] of [
    ['other iD in scholar_active', (x) => x.scholarActive.push({ cwid: 'tst4001', orcid: ID2 }), 'other_id'],
    ['other iD confirmed', (x) => x.decisions.push({ cwid: 'tst4001', orcid: ID2, status: 'confirmed', decided_at: null, decided_by: null }), 'other_id'],
    ['iD held by someone else', (x) => x.scholarActive.push({ cwid: 'xyz9001', orcid: ID }), 'held_other'],
  ]) {
    const h = harness()
    await h.call('POST', { cwid: 'tst4001', orcid: ID })
    change(h)
    const g = await h.call('GET', { cwid: 'tst4001', orcid: ID })
    assert.deepEqual([g.body.state, g.body.withdrawable], [shows, true], label)
    const d = await h.call('DELETE', { cwid: 'tst4001', orcid: ID })
    assert.deepEqual([d.code, d.body.state, d.body.withdrawable], [200, shows, false], label)
    assert.equal(h.proposals.length, 0, label)
    // The iD is free again for its real owner.
    assert.equal((await h.call('GET', { cwid: 'own5001', orcid: ID })).body.state, shows === 'held_other' ? 'held_other' : 'none', label)
  }
  const plain = harness()
  assert.equal((await plain.call('GET', { cwid: 'tst4001', orcid: ID })).body.withdrawable, false)
})

test('states: confirmed, different iD on file, and Scholars wins over the proposal', () => {
  const f = (o = {}) => ({ proposal: null, decisions: [], scholarActive: [], ...o })
  assert.deepEqual(proposalState('tst4001', ID, f()), { state: 'none' })
  assert.deepEqual(proposalState('tst4001', ID, f({ scholarActive: [{ cwid: 'tst4001', orcid: ID }] })), { state: 'confirmed', decidedAt: null })
  assert.deepEqual(proposalState('tst4001', ID, f({ decisions: [{ cwid: 'tst4001', orcid: ID, status: 'confirmed', decided_at: '2026-12-11 02:00:00' }] })),
    { state: 'confirmed', decidedAt: '2026-12-11T02:00:00.000Z' })
  assert.deepEqual(proposalState('tst4001', ID, f({ scholarActive: [{ cwid: 'tst4001', orcid: ID2 }] })), { state: 'other_id', onFile: ID2 })
  assert.deepEqual(proposalState('tst4001', ID, f({ decisions: [{ cwid: 'tst4001', orcid: ID2, status: 'confirmed', decided_at: null }] })), { state: 'other_id', onFile: ID2 })
  // A live scholar with no iD on file yet is not "different iD".
  assert.deepEqual(proposalState('tst4001', ID, f({ scholarActive: [{ cwid: 'tst4001', orcid: null }] })), { state: 'none' })
})

test('missing tables fail closed: GET says unavailable, writes 503, and it is logged', async () => {
  const missing = Object.assign(new Error('no table'), { original: { errno: 1146, code: 'ER_NO_SUCH_TABLE' } })
  const store = { ...db().store, facts: async () => { throw missing } }
  const h = harness({ store })
  const g = await h.call('GET', { cwid: 'tst4001', orcid: ID })
  assert.deepEqual([g.code, g.body.state], [200, 'unavailable'])
  assert.equal((await h.call('POST', { cwid: 'tst4001', orcid: ID })).code, 503)
  assert.equal((await h.call('DELETE', { cwid: 'tst4001', orcid: ID })).code, 503)
  assert.ok(h.logs.some((l) => /table missing/.test(l)))
  assert.ok(!h.logs.some((l) => l.includes('tst4001')), 'no cwid in logs')
})

test('a race on the unique iD answers 409, and a missing subject still sends without a snapshot', async () => {
  const d = db()
  const store = { ...d.store, insert: async () => { throw Object.assign(new Error('dup'), { original: { errno: 1062 } }) } }
  assert.equal((await harness({ store }).call('POST', { cwid: 'tst4001', orcid: ID })).code, 409)
  const h = harness({ subject: async () => null })
  assert.equal((await h.call('POST', { cwid: 'zzz9999', orcid: ID })).code, 201)
  assert.equal(h.proposals[0].subject_name, null)
})

test('unsupported methods are 405', async () => {
  assert.equal((await harness().call('PUT', { cwid: 'tst4001', orcid: ID })).code, 405)
})
