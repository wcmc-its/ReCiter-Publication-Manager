// Unit tests for src/utils/authorshipRow.ts (/authorships table row). Run with `npm test`.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { orcidLaneBulkWhere } from '../controllers/db/authorshipQueueSql.ts'
import {
    ioBand, ioBadgeText, ioBadge, shortInstitution, roleLine, formatRowDate,
    splitAffiliation, sourceBadgeText, shortcutsLine, parkedNote,
    ioScoreText, fgLine, bylineParts, rankCandidates, confidenceLevel, confidenceTip, CONFIDENCE_HIGH, CONFIDENCE_MEDIUM, compareHint, shareLine, venueFitBand, orcidMatchTip, topOrcidSource, orcidLaneBulkOk, isDeliberateClick, pickOrcidHolder,
    deptLabel, venueFitRatio, venueFitMarker, directoryRole, netidAfterPaper, venueFitTip, venuePointsTo, venuePointsTip, VENUE_POINTS_GAP, cornellRoles,
} from '../src/utils/authorshipRow.ts'

test('ioBand uses the page bands (90 / 50)', () => {
    assert.equal(ioBand(99.8), 'High')
    assert.equal(ioBand(90), 'High')
    assert.equal(ioBand(89.99), 'Medium')
    assert.equal(ioBand(50), 'Medium')
    assert.equal(ioBand(49.9), 'Low')
    assert.equal(ioBand(0), 'Low')
    assert.equal(ioBand(undefined), null)
    assert.equal(ioBand(null), null)
})

test('venueFitBand: >= 1 good, < -1 poor, nothing in between or when unknown', () => {
    assert.equal(venueFitBand(1), 'good')
    assert.equal(venueFitBand(2.4), 'good')
    assert.equal(venueFitBand(0.999), null)
    assert.equal(venueFitBand(0), null)
    assert.equal(venueFitBand(-1), null)
    assert.equal(venueFitBand(-1.001), 'poor')
    assert.equal(venueFitBand(-3), 'poor')
    assert.equal(venueFitBand(null), null)
    assert.equal(venueFitBand(undefined), null)
    assert.equal(venueFitBand(NaN), null)
})

test('orcidMatchTip names the ORCID when the row has one', () => {
    assert.equal(orcidMatchTip('0000-0002-1825-0097'), 'The byline ORCID 0000-0002-1825-0097 is on file for this person')
    assert.equal(orcidMatchTip(' 0000-0002-1825-0097 '), 'The byline ORCID 0000-0002-1825-0097 is on file for this person')
    assert.equal(orcidMatchTip(null), 'The byline ORCID is on file for this person')
    assert.equal(orcidMatchTip(undefined), 'The byline ORCID is on file for this person')
    assert.equal(orcidMatchTip(''), 'The byline ORCID is on file for this person')
})

test('orcidMatchTip says where the iD comes from when the candidate carries an orcid_source', () => {
    const base = 'The byline ORCID 0000-0002-1825-0097 is on file for this person'
    assert.equal(orcidMatchTip('0000-0002-1825-0097', 'scholars'), `${base} (confirmed in Scholars)`)
    assert.equal(orcidMatchTip('0000-0002-1825-0097', 'affiliation_manager'), `${base} (from the Cornell library's list)`)
    assert.equal(orcidMatchTip('0000-0002-1825-0097', 'inferred'), `${base} (inferred from accepted publications)`)
    assert.equal(orcidMatchTip(null, 'scholars'), 'The byline ORCID is on file for this person (confirmed in Scholars)')
    // no source, or one this page does not know: as before
    for (const s of [undefined, null, '', 'something_new', 'constructor']) assert.equal(orcidMatchTip('0000-0002-1825-0097', s), base)
})

test('topOrcidSource reads the first candidate only', () => {
    assert.equal(topOrcidSource(JSON.stringify([{ cwid: 'a', orcid_match: true, orcid_source: 'inferred' }, { cwid: 'b', orcid_source: 'scholars' }])), 'inferred')
    assert.equal(topOrcidSource(JSON.stringify([{ cwid: 'a', orcid_match: true }])), undefined)
    for (const j of [undefined, null, '', 'not json', '{}', '[]', '[null]', '[{"orcid_source": 7}]']) assert.equal(topOrcidSource(j), undefined)
})

// The ORCID match lane's bulk rule. SQL copy: orcidLaneBulkWhere (authorshipReviewQueues.test.mjs).
const orcidRow = (top_person_type, ...cands) => ({ top_person_type, candidate_cwids_json: JSON.stringify(cands) })

test('orcidLaneBulkOk: a WCM top pick is bulk-selectable only with a Scholars-confirmed iD', () => {
    const wcm = { cwid: 'abc2001', person_type: 'Full-time WCMC faculty', orcid_match: true }
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, orcid_source: 'scholars' })), true)
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, campus: 'wcm', orcid_source: 'scholars' })), true)
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, orcid_source: 'inferred' })), false)
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, campus: 'wcm', orcid_source: 'inferred' })), false)
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, orcid_source: 'affiliation_manager' })), false)
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', wcm)), false)                    // ranked before orcid_source
    assert.equal(orcidLaneBulkOk(orcidRow(null, { ...wcm, campus: 'wcm' })), false)
    // only the FIRST candidate counts: a Scholars iD on a runner-up does not open the row
    assert.equal(orcidLaneBulkOk(orcidRow('Full-time WCMC faculty', { ...wcm, orcid_source: 'inferred' }, { cwid: 'b', campus: 'cornell-ithaca', orcid_source: 'scholars' })), false)
    // campus wins over the person-type fallback
    assert.equal(orcidLaneBulkOk(orcidRow('Cornell Ithaca', { ...wcm, campus: 'wcm' })), false)
})

test('orcidLaneBulkOk: a row only the ORCID matched (top_orcid_match 2) is never bulk-selectable', () => {
    for (const row of [orcidRow('Faculty', { cwid: 'a', orcid_source: 'scholars' }), orcidRow('Cornell faculty', { cwid: 'a', campus: 'cornell-ithaca' })]) {
        assert.equal(orcidLaneBulkOk({ ...row, top_orcid_match: 1 }), true)
        assert.equal(orcidLaneBulkOk({ ...row, top_orcid_match: 2 }), false)
    }
})

test('orcidLaneBulkOk: a Cornell Ithaca top pick is selectable unless its iD is only inferred', () => {
    const ith = { cwid: 'aa123', person_type: 'Cornell faculty', orcid_match: true }
    for (const src of [{ orcid_source: 'inferred' }]) {
        assert.equal(orcidLaneBulkOk(orcidRow('Cornell faculty', { ...ith, ...src })), false)
        assert.equal(orcidLaneBulkOk(orcidRow('Cornell faculty', { ...ith, campus: 'cornell-ithaca', ...src })), false)
        assert.equal(orcidLaneBulkOk(orcidRow(null, { ...ith, campus: 'cornell-ithaca', ...src })), false)
    }
    for (const src of [{}, { orcid_source: 'scholars' }, { orcid_source: 'affiliation_manager' }, { orcid_source: null }]) {
        assert.equal(orcidLaneBulkOk(orcidRow('Cornell faculty', { ...ith, ...src })), true)                    // no campus key: person type
        assert.equal(orcidLaneBulkOk(orcidRow('Cornell faculty', { ...ith, campus: 'cornell-ithaca', ...src })), true)
        assert.equal(orcidLaneBulkOk(orcidRow(null, { ...ith, campus: 'cornell-ithaca', ...src })), true)               // campus alone is enough
    }
    assert.equal(orcidLaneBulkOk(orcidRow('Cornell Ithaca', { ...ith, campus: null })), true)                   // a null campus is no campus
})

// The value is the producer's, not ours: ReCiterDB update/identity_index.py CAMPUS_ITHACA, which
// aar_orchestrator.py copies into candidate_cwids_json. This is the shape of a row in the lane today.
test('orcidLaneBulkOk: the Ithaca campus marker is the one ReCiterDB writes, "cornell-ithaca"', () => {
    const produced = '[{"cwid":"rl_c","person_type":"Cornell Faculty","campus":"cornell-ithaca","orcid_match":true}]'
    assert.equal(orcidLaneBulkOk({ top_person_type: 'Cornell Faculty', candidate_cwids_json: produced }), true)
    assert.equal(orcidLaneBulkOk({ top_person_type: 'Cornell Faculty', candidate_cwids_json: produced.replace('"orcid_match":true', '"orcid_match":true,"orcid_source":"affiliation_manager"') }), true)
    assert.match(String(orcidLaneBulkWhere().val), /= 'cornell-ithaca'/)                             // the SQL copy names the same marker
})

// The lane's other bulk-accept paths (AuthorshipsTabs.tsx). Source pins, as scripts/check-authorships-*.mjs do.
test('ORCID match lane: Accept near-certain and a late Select-all reply both honour the lane rule', () => {
    const src = readFileSync(new URL('../src/components/elements/Authorships/AuthorshipsTabs.tsx', import.meta.url), 'utf8')
    // Accept near-certain acts on, counts and enables from the lane-filtered set only
    assert.ok(src.includes('const nearCertainInLane = nearCertain.filter(laneBulkOk);'))
    assert.ok(!src.includes('doBulkAccept(nearCertain)'))
    assert.ok(src.includes('doBulkAccept(nearCertainInLane)'))
    // a Select-all reply for filters the curator has since left is dropped
    assert.match(src, /useEffect\(\(\) => \{ selectAllSeqRef\.current \+= 1; setSelected\(new Set\(\)\);/)
    assert.ok(src.includes('if (selectAllSeqRef.current !== seq) return;'))
})

test('orcidLaneBulkOk: absent or malformed candidate JSON leaves a WCM row out and an Ithaca row in', () => {
    for (const json of [undefined, null, '', 'not json', '{"orcid_source":"scholars"}', '[]', '[null]', '["scholars"]', '[{"orcid_source":"scholars"']) {
        assert.equal(orcidLaneBulkOk({ top_person_type: 'Full-time WCMC faculty', candidate_cwids_json: json }), false, String(json))
        assert.equal(orcidLaneBulkOk({ top_person_type: null, candidate_cwids_json: json }), false, String(json))
        assert.equal(orcidLaneBulkOk({ top_person_type: 'Cornell faculty', candidate_cwids_json: json }), true, String(json))
    }
})

test('ioBadgeText floors so the number never outranks its band', () => {
    assert.equal(ioBadgeText(99.8), '99')
    assert.equal(ioBadgeText(100), '100')
    assert.equal(ioBadgeText(89.6), '89')
    assert.equal(ioBadgeText(null), '—')
})

test('ioBadge: single, multi, no candidate, no score', () => {
    assert.deepEqual(ioBadge({ top_cwid: 'a', top_io_score: 98.1, single_candidate: true }), { text: '98', tone: 'slate', band: 'High' })
    assert.deepEqual(ioBadge({ top_cwid: 'a', top_io_score: 72, single_candidate: true }), { text: '72', tone: 'amber', band: 'Medium' })
    assert.deepEqual(ioBadge({ top_cwid: 'a', top_io_score: 12, single_candidate: true }), { text: '12', tone: 'red', band: 'Low' })
    // multi: best candidate, always amber until one is picked
    assert.deepEqual(ioBadge({ top_cwid: 'a', top_io_score: 97.9, single_candidate: false }), { text: '97', tone: 'amber', band: 'High' })
    assert.equal(ioBadge({ top_cwid: null, top_io_score: 99, single_candidate: true }).text, '—')
    assert.equal(ioBadge({ top_cwid: 'a', top_io_score: null, single_candidate: true }).tone, 'muted')
})

test('roleLine joins type, dept and a short institution', () => {
    assert.equal(roleLine('Staff', 'Library', 'Weill Cornell Medicine'), 'Staff · Library · WCM')
    assert.equal(roleLine('Full-Time Faculty', null, 'Weill Cornell Medical College'), 'Full-Time Faculty · WCM')
    assert.equal(roleLine('Student MD (NYC)', '', ''), 'Student MD (NYC)')
    assert.equal(roleLine(undefined, 'Medicine', 'Memorial Sloan Kettering'), 'Medicine · Memorial Sloan Kettering')
    assert.equal(shortInstitution('Cornell University'), 'Cornell')
    assert.equal(shortInstitution('NewYork-Presbyterian'), 'NYP')
})

test('formatRowDate writes the prototype form', () => {
    assert.equal(formatRowDate('2025-10-13'), '2025 Oct 13')
    assert.equal(formatRowDate('2025-05-08T00:00:00.000Z'), '2025 May 8')
    assert.equal(formatRowDate('2026-09'), '2026 Sep')
    assert.equal(formatRowDate('Spring 2025'), 'Spring 2025')
    assert.equal(formatRowDate(undefined), '')
})

test('splitAffiliation isolates the first match', () => {
    const re = /Weill[ -]Cornell(?:\s+(?:Medicine|Medical College))?/i
    assert.deepEqual(splitAffiliation('Dept of Medicine, Weill Cornell Medicine, New York', re),
        { pre: 'Dept of Medicine, ', hit: 'Weill Cornell Medicine', post: ', New York' })
    assert.deepEqual(splitAffiliation('Mayo Clinic', re), { pre: 'Mayo Clinic', hit: '', post: '' })
})

test('sourceBadgeText and shortcutsLine', () => {
    assert.equal(sourceBadgeText('pubmed'), 'PubMed')
    assert.equal(sourceBadgeText(undefined), 'PubMed')
    assert.equal(sourceBadgeText('scopus'), 'Scopus · not in PubMed')
    assert.equal(sourceBadgeText('openalex'), 'OpenAlex · not in PubMed')
    assert.deepEqual(shortcutsLine(true), ['J/K move', 'Y accept', 'N reject', 'S snooze', 'X select', 'U undo', '? all shortcuts'])
    assert.deepEqual(shortcutsLine(false), ['J/K move', 'U undo', '? all shortcuts'])
    // Snoozed / Dismissed can select rows for bulk Reopen.
    assert.deepEqual(shortcutsLine(false, true), ['J/K move', 'X select', 'U undo', '? all shortcuts'])
})

test('parkedNote: the note above a parked row\'s Reopen', () => {
    assert.equal(parkedNote('snoozed', '2027-01-28'), 'Snoozed until 2027 Jan 28')
    assert.equal(parkedNote('snoozed', '2027-01-28T05:00:00.000Z'), 'Snoozed until 2027 Jan 28')
    assert.equal(parkedNote('snoozed', null), 'Snoozed')
    assert.equal(parkedNote('dismissed', '2027-01-28'), 'Dismissed')
    assert.equal(parkedNote('open', '2027-01-28'), '')
})

test('ioScoreText floors and names the band', () => {
    assert.equal(ioScoreText(99.8), '99 · High')
    assert.equal(ioScoreText(71.2), '71 · Medium')
    assert.equal(ioScoreText(12), '12 · Low')
    assert.equal(ioScoreText(null), '—')
})

test('fgLine says which side of the 30 cut, and why there is none', () => {
    assert.equal(fgLine(89.4, 'pubmed'), '89 · at or above the 30 cut')
    assert.equal(fgLine(30, 'pubmed'), '30 · at or above the 30 cut')
    assert.equal(fgLine(29.99, 'pubmed'), '29 · below the 30 cut')
    assert.equal(fgLine(null, 'pubmed'), 'None · production never scored this person')
    assert.equal(fgLine(55, 'scopus'), 'None · Scopus rows are not scored by production')
    assert.equal(fgLine(undefined, 'openalex'), 'None · OpenAlex rows are not scored by production')
})

test('bylineParts highlights the target and elides long lists around it', () => {
    assert.deepEqual(bylineParts(['Mei Lin', 'Michael Bales', 'Paul J Albert'], 1),
        { pre: 'Mei Lin, ', tgt: 'Michael Bales', post: ', Paul J Albert' })
    assert.deepEqual(bylineParts(['A B'], 0), { pre: '', tgt: 'A B', post: '' })
    // not found: the whole list, no highlight
    assert.deepEqual(bylineParts(['A', 'B'], -1), { pre: 'A, B', tgt: '', post: '' })
    const many = Array.from({ length: 30 }, (_, i) => `N${i}`)
    const p = bylineParts(many, 15)
    assert.equal(p.tgt, 'N15')
    assert.equal(p.pre, 'N0, N1, N2, …, N14, ')
    assert.equal(p.post, ', N16, …, N29')
    // target at the end of a long list
    const q = bylineParts(many, 29)
    assert.equal(q.pre, 'N0, N1, N2, …, N28, ')
    assert.equal(q.post, '')
    assert.deepEqual(bylineParts([], 0), { pre: '', tgt: '', post: '' })
})

test('rankCandidates: ORCID match, then confidence, none last, ties in the given order; rejected last; retired out', () => {
    const c = [
        { cwid: 'a', confidence: 0.4 },
        { cwid: 'b', confidence: null },
        { cwid: 'c', confidence: 0.99, already_rejected: true },
        { cwid: 'd', confidence: 0.99, retired_cwid: true },
        { cwid: 'e', confidence: 0.9 },
        { cwid: 'f', confidence: 0.4 },
        { cwid: 'g', confidence: 0.1, orcid_match: true },
        { cwid: 'h' },
        { cwid: 'i', confidence: 0, orcid_match: false },
    ]
    assert.deepEqual(rankCandidates(c).map((x) => x.cwid), ['g', 'e', 'a', 'f', 'i', 'b', 'h', 'c'])
    assert.deepEqual(c.map((x) => x.cwid).join(''), 'abcdefghi') // the input is not reordered
    assert.deepEqual(rankCandidates([]), [])
})

test('confidenceLevel and confidenceTip: High from 0.8, Medium from 0.5, nothing without a number', () => {
    assert.equal(CONFIDENCE_HIGH, 0.8)
    assert.equal(CONFIDENCE_MEDIUM, 0.5)
    assert.equal(confidenceLevel(1), 'High')
    assert.equal(confidenceLevel(0.8), 'High')
    assert.equal(confidenceLevel(0.799), 'Medium')
    assert.equal(confidenceLevel(0.54), 'Medium') // initial-only match in a cohort of two
    assert.equal(confidenceLevel(0.5), 'Medium')
    assert.equal(confidenceLevel(0.499), 'Low')
    assert.equal(confidenceLevel(0), 'Low')
    assert.equal(confidenceLevel(null), null)
    assert.equal(confidenceLevel(undefined), null)
    assert.equal(confidenceLevel(NaN), null)
    assert.equal(confidenceTip(0.617), 'Match confidence 62%')
    assert.equal(confidenceTip(0), 'Match confidence 0%')
    assert.equal(confidenceTip(null), '')
})

test('compareHint and shareLine', () => {
    assert.equal(compareHint(), "Click a person's column heading to assign this authorship to them.")
    assert.equal(shareLine(5, true), '5 people share this name · click one to assign')
    assert.equal(shareLine(5, false), '5 people share this name')
})

test('isDeliberateClick: a single click with nothing selected, never a double-click or a text selection', () => {
    assert.equal(isDeliberateClick(1, ''), true)
    assert.equal(isDeliberateClick(0, ''), true)   // keyboard-synthesised click
    assert.equal(isDeliberateClick(2, ''), false)
    assert.equal(isDeliberateClick(1, 'abc2001'), false)
})

test('dropMiddleInitials drops only middle initials', async () => {
    const { dropMiddleInitials } = await import('../src/utils/authorshipRow.ts')
    assert.equal(dropMiddleInitials('Eliot T. Miller'), 'Eliot Miller')
    assert.equal(dropMiddleInitials('Eliot T Miller'), 'Eliot Miller')
    assert.equal(dropMiddleInitials('Mary J.K. Smith'), 'Mary Smith')
    assert.equal(dropMiddleInitials('Yan Chun Zhu'), null)
    assert.equal(dropMiddleInitials('Yan Li Zhu'), null)
    assert.equal(dropMiddleInitials('K. Cummings'), null)
    assert.equal(dropMiddleInitials('Eliot Miller'), null)
})

test('deptLabel: generic Cornell Tech HR units read "Cornell Tech", with a title when there is one', () => {
    assert.equal(deptLabel('Faculty and Research'), 'Cornell Tech')
    assert.equal(deptLabel(' Tech Instruction '), 'Cornell Tech')
    assert.equal(deptLabel('JTC Instruction', 'Assistant Professor'), 'Cornell Tech · Assistant Professor')
    assert.equal(deptLabel('faculty and research', '  '), 'Cornell Tech')
    // the name the producer now stores
    assert.equal(deptLabel('Cornell Tech', 'Professor'), 'Cornell Tech · Professor')
    assert.equal(deptLabel('Cornell Tech'), 'Cornell Tech')
    // every other department as it comes, title or not
    assert.equal(deptLabel('CALS Animal Science', 'Professor'), 'CALS Animal Science')
    assert.equal(deptLabel(' Medicine '), 'Medicine')
    assert.equal(deptLabel(null, 'Professor'), '')
    assert.equal(deptLabel(undefined), '')
})

test('venueFitRatio: whole numbers from 2x, one decimal in between, capped at 50', () => {
    assert.equal(venueFitRatio(1.354), '4×')
    assert.equal(venueFitRatio(-3.381), '1/29')
    assert.equal(venueFitRatio(-2.35), '1/10')
    assert.equal(venueFitRatio(-3.577), '1/36')
    assert.equal(venueFitRatio(-4.257), '<1/50')
    assert.equal(venueFitRatio(4.5), '>50×')
    assert.equal(venueFitRatio(Math.LN2), '2×')
    assert.equal(venueFitRatio(-Math.LN2), '1/2')
    assert.equal(venueFitRatio(0.26), '1.3×')
    assert.equal(venueFitRatio(-0.2), '0.8×')
    assert.equal(venueFitRatio(0), '1.0×')
    assert.equal(venueFitRatio(null), '')
    assert.equal(venueFitRatio(undefined), '')
    assert.equal(venueFitRatio(NaN), '')
})

test('venueFitMarker: only at 2x or more either way, up or down, with a sentence tip', () => {
    assert.deepEqual(venueFitMarker(1.354, 'Cornell Tech'),
        { text: '4× field', tone: 'up', tip: "Cornell Tech publishes in this venue's field 4× as often as Cornell overall" })
    assert.deepEqual(venueFitMarker(-3.381, 'CALS Animal Science'),
        { text: '1/29 field', tone: 'down', tip: "CALS Animal Science publishes in this venue's field 1/29 as often as Cornell overall" })
    assert.equal(venueFitMarker(-4.257).text, '<1/50 field')
    assert.equal(venueFitMarker(-4.257).tip, "This department publishes in this venue's field less than 1/50 as often as Cornell overall")
    assert.equal(venueFitMarker(5).tip, "This department publishes in this venue's field more than 50× as often as Cornell overall")
    assert.equal(venueFitMarker(Math.LN2).text, '2× field')
    assert.equal(venueFitMarker(-Math.LN2).text, '1/2 field')
    assert.equal(venueFitMarker(0.69), null)
    assert.equal(venueFitMarker(-0.5), null)
    assert.equal(venueFitMarker(0), null)
    assert.equal(venueFitMarker(null), null)
    assert.equal(venueFitMarker(undefined), null)
    assert.equal(venueFitTip(null, 'X'), '')
})

const FENG = [
    { cwid: 'cf1', name: 'Chao Feng', dept: 'Faculty and Research', venue_fit: 1.354 },
    { cwid: 'cf2', name: 'Chenhan Feng', dept: 'CALS Animal Science', venue_fit: -3.381 },
    { cwid: 'cf3', name: 'Chen Feng', dept: 'Engineering', venue_fit: -2.35 },
    { cwid: 'cf4', name: 'Chenxi Feng', dept: 'Physics', venue_fit: -4.257 },
    { cwid: 'cf5', name: 'Cheng Feng', dept: 'Chemistry', venue_fit: -3.577 },
]

test('venuePointsTo: the example row points to Chao Feng, 3.70 ahead of Chen Feng', () => {
    const p = venuePointsTo(FENG, 'cf1')
    assert.equal(p.top.name, 'Chao Feng')
    assert.equal(p.second.name, 'Chen Feng')
    assert.equal(p.gap.toFixed(2), '3.70')
    assert.equal(venuePointsTip(p),
        "Chao Feng's department (Cornell Tech) publishes in this venue's field 4× as often as Cornell overall; " +
        "the next best candidate, Chen Feng's department (Engineering) publishes in this venue's field 1/10 as often as Cornell overall.")
    // no top_cwid: the producer's first entry is the top
    assert.equal(venuePointsTo(FENG).top.cwid, 'cf1')
    // case-insensitive cwid match
    assert.equal(venuePointsTo(FENG, 'CF1').top.cwid, 'cf1')
})

test('venuePointsTo: nothing unless the top candidate leads every other fit by >= 2', () => {
    assert.equal(VENUE_POINTS_GAP, 2)
    // the top candidate is not the best fit
    assert.equal(venuePointsTo(FENG, 'cf3'), null)
    // gap just under 2, and exactly 2
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 1.5 }, { cwid: 'b', venue_fit: -0.49 }], 'a'), null)
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 1.5 }, { cwid: 'b', venue_fit: -0.5 }], 'a').second.cwid, 'b')
    // a single candidate, or only one with a fit: nothing to compare
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 3 }], 'a'), null)
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 3 }, { cwid: 'b', venue_fit: null }, { cwid: 'c' }], 'a'), null)
    // the top candidate has no fit
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: null }, { cwid: 'b', venue_fit: -3 }, { cwid: 'c', venue_fit: -4 }], 'a'), null)
    // a retired cwid does not count as a competitor, nor as the top
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 2 }, { cwid: 'r', venue_fit: 1.5, retired_cwid: true }, { cwid: 'b', venue_fit: -1 }], 'a').second.cwid, 'b')
    assert.equal(venuePointsTo([{ cwid: 'a', venue_fit: 2, retired_cwid: true }, { cwid: 'b', venue_fit: -1 }, { cwid: 'c', venue_fit: -2 }], 'a'), null)
    // top_cwid not among the candidates
    assert.equal(venuePointsTo(FENG, 'zz9'), null)
    assert.equal(venuePointsTo([], 'a'), null)
})

test('directoryRole names Cornell roles instead of the campus marker; WCM is unchanged', () => {
    assert.equal(directoryRole(['cornell-ithaca', 'cornell-alumni']), 'alumni')
    assert.equal(directoryRole(['cornell-ithaca', 'cornell-alumni', 'cornell-former-postdoc']), 'alumni, former postdoc')
    assert.equal(directoryRole(['cornell-ithaca']), '')
    assert.equal(directoryRole(['academic', 'academic-faculty']), 'academic +1')
    assert.equal(directoryRole(['wcm-directory']), 'wcm-directory')
    assert.equal(directoryRole(undefined), '')
})

test('cornellRoles names stored Cornell roles in a stable order, ignoring the campus marker and WCM slugs', () => {
    assert.equal(cornellRoles(['cornell-retiree', 'cornell-ithaca', 'employee-exempt', 'cornell-emeritus', 'cornell-emeritus']), 'emeritus, retiree')
    assert.equal(cornellRoles(['cornell-retired-faculty', 'cornell-emeritus']), 'emeritus, retired faculty')
    assert.equal(cornellRoles(['cornell-ithaca']), '')
    assert.equal(cornellRoles(['academic-faculty']), '')
    assert.equal(cornellRoles(undefined), '')
})

test('netidAfterPaper flags a Cornell NetID created a year or more after the paper', () => {
    const c = (created) => ({ source: 'cornell', created })
    assert.equal(netidAfterPaper(c('2026-04-03'), '2022-04-07'), 'NetID 3 years after paper')
    assert.equal(netidAfterPaper(c('2023-04-07'), '2022-04-07'), '') // 365 days, under a year
    assert.equal(netidAfterPaper(c('2023-05-07'), '2022-04-07'), 'NetID 1 year after paper')
    assert.equal(netidAfterPaper(c('2015-07-08'), '2022-04-07'), '')
    assert.equal(netidAfterPaper(c('2001-08-04'), '1995-01-01'), '') // bulk load
    assert.equal(netidAfterPaper({ source: 'wcm', created: '2026-04-03' }, '2022-04-07'), '')
    assert.equal(netidAfterPaper(c(null), '2022-04-07'), '')
    assert.equal(netidAfterPaper(c('2026-04-03'), null), '')
})

test('pickOrcidHolder: first table that names anyone decides; candidates and ties offer nobody', () => {
    const g = (scholars, profile, cornell) => [
        { source: 'scholars', ids: scholars }, { source: 'profile', ids: profile },
        { source: 'affiliation_manager', ids: cornell },
    ]
    // Nobody names the iD.
    assert.equal(pickOrcidHolder(g([], [], []), ['abc1001']), null)
    // The holder is not a candidate: offered, from the most trusted table that names them.
    assert.deepEqual(pickOrcidHolder(g([], ['zzz9001'], ['xyz12']), ['abc1001']), { id: 'zzz9001', source: 'profile' })
    // The same person twice in one table (case differs) is one holder.
    assert.deepEqual(pickOrcidHolder(g(['zzz9001', 'ZZZ9001'], [], []), []), { id: 'zzz9001', source: 'scholars' })
    // Already a candidate (case-insensitively): the candidate row carries the ORCID chip already.
    assert.equal(pickOrcidHolder(g(['ZZZ9001'], [], []), ['zzz9001']), null)
    // Two people for one iD in the deciding table: no guess, and a lower table does not break the tie.
    assert.equal(pickOrcidHolder(g(['zzz9001', 'zzz9002'], ['abc1001'], []), []), null)
    // Blank ids are ignored.
    assert.deepEqual(pickOrcidHolder(g([''], [], ['xyz12']), []), { id: 'xyz12', source: 'affiliation_manager' })
    assert.equal(orcidMatchTip('0000-0000-0000-0000', 'profile'),
        "The byline ORCID 0000-0000-0000-0000 is on file for this person (saved on the person's profile)")
})
