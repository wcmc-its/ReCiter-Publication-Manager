// The NextAuth session is a cookie: a big proxy grant must not be copied into it several times
// (est4003, 111 proxies -> 8.6 KB cookie -> "400 Request Header Or Cookie Too Large"). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { encode } from 'next-auth/jwt'
import { stripScopeColumns } from '../src/utils/viewAs.js'

const proxies = Array.from({ length: 111 }, (_, i) => `abc${2000 + i}`)
const row = {
  userID: 2501, personIdentifier: 'est4003', nameFirst: 'Eileen ruth', nameLast: 'Torres',
  email: 'est4003@med.cornell.edu', status: 1, modifyTimestamp: new Date('2026-12-21T17:35:05Z'),
  scope_person_types: '["affiliate-alumni-md-phd","student-md-phd-tri-i"]', scope_org_units: null,
  scope_institutions: null, proxy_person_ids: JSON.stringify(proxies),
}
// Direct-login shape: the row nested twice (user.databaseUser.databaseUser).
const user = { statusCode: 200, databaseUser: { ...row, userRoles: '[]', databaseUser: { ...row } } }

test('stripScopeColumns drops the columns at every depth and keeps the rest', () => {
  const out = stripScopeColumns(user)
  assert.ok(!JSON.stringify(out).includes('proxy_person_ids'))
  assert.ok(!JSON.stringify(out).includes('scope_person_types'))
  assert.equal(out.databaseUser.databaseUser.personIdentifier, 'est4003')
  assert.ok(out.databaseUser.modifyTimestamp instanceof Date)
  assert.equal(stripScopeColumns(null), null)
})

test('a 111-proxy session cookie fits in one 4 KB chunk', async () => {
  const token = {
    user: stripScopeColumns(user), databaseUser: stripScopeColumns(row), username: 'est4003',
    userRoles: '[]', scopeData: '{"personTypes":["affiliate-alumni-md-phd"]}',
    proxyPersonIds: JSON.stringify(proxies),
  }
  const cookie = await encode({ token, secret: 'x'.repeat(32) })
  assert.ok(cookie.length < 4000, `cookie is ${cookie.length} bytes`)
})
