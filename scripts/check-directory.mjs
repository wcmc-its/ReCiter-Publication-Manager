#!/usr/bin/env node
/**
 * The pure half of the directory lookup (src/lib/directory.ts) plus the two preview branches it
 * feeds (src/lib/bulkAssign.ts).
 * Run: node --experimental-strip-types scripts/check-directory.mjs
 *
 * No prerequisites, no LDAP bind, no DB, no build — same reason check-assign-gate.mjs is pure:
 * every caller of directoryIdentityPayload() ends in POST /reciter/identity/, which creates a
 * real DynamoDB Identity record, so the mapping cannot be exercised in place.
 *
 * Four sections:
 *   1. filter building   — injection safety and prefix-only matching
 *   2. attribute mapping — LDAP entry -> DirectoryPerson, both directories
 *   3. mint payload      — DirectoryPerson -> the ReCiter Identity body
 *   4. preview           — the two new typedCwidPreview branches, and their ORDER
 *
 * The Cornell fixtures are real entries, read from ldaps://query.directory.cornell.edu on
 * 2026-09-07 while sizing the local-only assign backlog. kjc39 and aw847 are both in that
 * backlog today: 255 rows / 67 people assigned to identifiers ReCiter has never had, so nothing
 * was ever written for any of them.
 */

import assert from "node:assert/strict";
import {
  escapeLdapFilter, buildNameFilter, projectWcmPerson, projectCornellPerson,
  directoryIdentityPayload, cornellPersonTypes, ldapDate,
  institutionForPrimaryOrg, PRIMARY_ORG_INSTITUTION, mergeDirectoryPeople, nearMissQuery,
  affiliationDeptMatch, affilTokens,
} from "../src/lib/directory.ts";
import { typedCwidPreview } from "../src/lib/bulkAssign.ts";

let n = 0;
import { readFileSync } from "node:fs";
const check = (label, actual, expected) => {
  assert.deepEqual(actual, expected, `${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  console.log(`  PASS ${label} -> ${typeof actual === "object" ? JSON.stringify(actual) : actual}`);
  n++;
};
const ok = (label, cond) => check(label, !!cond, true);

// ---------------------------------------------------------------------------- 1. filters
console.log("\nfilter building — a typed string is data, never syntax:");
check("a literal asterisk is escaped, not treated as a wildcard",
  escapeLdapFilter("a*b"), "a\\2ab");
check("parens and backslash are escaped",
  escapeLdapFilter("a(b)c\\d"), "a\\28b\\29c\\5cd");
ok("an injected filter cannot close the enclosing clause",
  !buildNameFilter("x)(uid=*", "(objectClass=person)", []).includes(")(uid=*)"));
ok("tokens are matched as PREFIXES — never a leading wildcard, which would de-index the scan",
  !buildNameFilter("cummings", "(objectClass=person)", []).includes("=*"));
check("exact mode drops every wildcard — the size-limited prefix pass was hiding sn=Li behind Livanos/Lin/… (2026-09-15)",
  buildNameFilter("alexandra li", "(objectClass=eduPerson)", ["weillCornellEduCWID"], false, true),
  "(&(objectClass=eduPerson)"
  + "(|(givenName=alexandra)(sn=alexandra)(displayName=alexandra)(weillCornellEduCWID=alexandra))"
  + "(|(givenName=li)(sn=li)(displayName=li)(weillCornellEduCWID=li)))");
ok("exact mode ignores wordStart",
  !buildNameFilter("alexandra li", "(objectClass=eduPerson)", [], true, true).includes("* "));
check("a dotted initial is a prefix, not a literal dot: \"Q.X. Zzyzx\" searches as \"Q X Zzyzx\"",
  buildNameFilter("Q.X. Zzyzx", "(objectClass=person)", []),
  buildNameFilter("Q X Zzyzx", "(objectClass=person)", []));
check("multiple tokens are AND-ed, each as its own OR over the name attributes",
  buildNameFilter("kevin cummings", "(objectClass=person)", ["uid"]),
  "(&(objectClass=person)"
  + "(|(givenName=kevin*)(sn=kevin*)(displayName=kevin*)(uid=kevin*))"
  + "(|(givenName=cummings*)(sn=cummings*)(displayName=cummings*)(uid=cummings*)))");
// #1019. mal4002 is givenName "Marcos", sn "Lu Wang": "marcos wang" found nothing prefix-only.
// The WCM call site asks for wordStart, which ORs in `* tok*` — the token at the start of a
// LATER word. Verified live against ED 2026-09-12: this exact filter returns mal4002.
const wcmFilter = buildNameFilter("marcos wang", "(objectClass=eduPerson)",
  ["weillCornellEduCWID", "weillCornellEduMiddleName"], true);
ok("wordStart: a token also matches at the start of a later word — (sn=* wang*)",
  wcmFilter.includes("(sn=* wang*)"));
ok("wordStart: ...and the plain prefix form is still there beside it",
  wcmFilter.includes("(sn=wang*)"));
ok("wordStart: middle name is among the WCM attributes searched",
  wcmFilter.includes("(weillCornellEduMiddleName=* wang*)"));
ok("wordStart: a literal asterisk is STILL escaped, never a wildcard",
  buildNameFilter("mar*cos", "(objectClass=eduPerson)", [], true).includes("(sn=* mar\\2acos*)")
  && !buildNameFilter("mar*cos", "(objectClass=eduPerson)", [], true).includes("mar*cos"));
ok("wordStart is opt-in — the Cornell (default) form has no `=* ` at all",
  !buildNameFilter("marcos wang", "(objectClass=person)", ["uid"]).includes("=* "));

// ------------------------------------------------------------------------- 2. attribute map
console.log("\nattribute mapping — a raw LDAP entry becomes a DirectoryPerson:");

// Real Cornell entry, uid=kjc39, 2026-09-07.
const cummings = projectCornellPerson({
  uid: "kjc39", displayName: "Kevin J. Cummings", givenName: "Kevin", sn: "Cummings",
  mail: "kjc39@cornell.edu", cornelledudeptname1: "CVM - Public and Ecosystem Health DEPT",
  cornelleduwrkngtitle1: "Professor", cornelleduprimaryaffiliation: "faculty",
});
check("cornell: id is the bare netid", cummings.id, "kjc39");
check("cornell: campus marker leads the person types, then the directory's own vocabulary",
  cummings.personTypes, ["cornell-ithaca", "cornell-faculty"]);
check("cornell: working title wins over the university title", cummings.title, "Professor");
check("cornell: no WCM bridge for a Cornell-only person", cummings.wcmCwid, null);

// Real Cornell entry, uid=aw847 — the duplicate-person bridge, live in production today.
const wang = projectCornellPerson({
  uid: "aw847", displayName: "Alan Wang", mail: "aw847@cornell.edu",
  cornelleduprimaryaffiliation: "exception", cornellEduCWID: "alw4013",
});
check("cornell: cornellEduCWID is captured — this is the bridge", wang.wcmCwid, "alw4013");
check("cornell: a nameless-but-present record still projects", wang.name, "Alan Wang");

// Real Cornell entry, uid=mh2482 — alumni. Scholars' Cornell client filters these out at the
// LDAP layer; we deliberately do not, because a 2021 paper still needs attributing.
const alum = projectCornellPerson({
  uid: "mh2482", displayName: "Mingyu He", mail: "mh2482@cornell.edu",
  cornelleduprimaryaffiliation: "alumni",
});
check("cornell: alumni are projected, not dropped", alum.personTypes, ["cornell-ithaca", "cornell-alumni"]);

check("cornell: preferred name beats the legal one — it is what appears on a byline",
  projectCornellPerson({
    uid: "mtw1", givenName: "Martin", sn: "Wells",
    cornelleduprefgivenname: "Marty", cornelleduprefsn: "Wells",
  }).givenName, "Marty");
check("cornell: multi-valued cornelleduaffiliation is the real person-type vocabulary",
  projectCornellPerson({
    uid: "x1", givenName: "A", sn: "B", cornelleduaffiliation: ["academic", "faculty"],
  }).personTypes, ["cornell-ithaca", "cornell-academic", "cornell-faculty"]);
check("cornell: an entry with no uid is not a person", projectCornellPerson({ sn: "Nobody" }), null);

const staff = projectWcmPerson({
  uid: "abc9001", weillCornellEduCWID: "abc9001", displayName: "Jane Q Doe",
  givenName: "Jane", weillCornellEduMiddleName: "Quinn", sn: "Doe",
  mail: ["Jane.Doe@med.cornell.edu"], weillCornellEduDepartment: "Radiology",
  weillCornellEduPersonTypeCode: ["staff"], title: "Research Coordinator",
});
check("wcm: the CWID is the identifier, not the uid attribute", staff.id, "abc9001");
// REVERSED 2026-09-08. This previously asserted ["wcm-staff"], on the rationale that the types
// should be namespaced so they could not be mistaken for Cornell's. The namespacing bought
// nothing — WCM's vocabulary is `academic-*` / `employee-*` / `affiliate-*` / `student-*` and
// Cornell's is `cornell-*`, already disjoint — and it cost a great deal: ED hands back
// ReCiter's OWN person types verbatim, so prefixing them produced a parallel vocabulary no
// cohort filter matches. Confirmed against a live Identity record: paa2013 carries
// "academic-faculty-weillfulltime" and "affiliate-cornell" unprefixed. 16 of the 61 people
// minted on 2026-09-08 were written with the prefixed form and needed repairing.
check("wcm: person types pass through unprefixed — ED already speaks ReCiter's vocabulary",
  staff.personTypes, ["staff"]);
check("wcm: emails are lowercased", staff.emails, ["jane.doe@med.cornell.edu"]);
check("wcm: middle name is carried — it reaches primaryName.middleInitial below",
  staff.middleName, "Quinn");
check("wcm: person types are never empty (ReCiter hides people whose personTypes is empty)",
  projectWcmPerson({ uid: "z1", givenName: "Z", sn: "Q" }).personTypes, ["wcm-directory"]);

// ---------------------------------------------------------------------------- 3. mint payload
console.log("\nmint payload — ReCiter's mandatory fields are uid,firstName,firstInitial,lastName:");

const p = directoryIdentityPayload(staff);
check("uid", p.uid, "abc9001");
check("primaryName carries every mandatory field", p.primaryName, {
  firstName: "Jane", firstInitial: "J", lastName: "Doe", middleName: "Quinn", middleInitial: "Q",
});
check("institution follows the source", p.primaryInstitution, "Weill Cornell Medicine");
check("department becomes an organizational unit of a type the ReCiter enum accepts",
  p.organizationalUnits, [{ organizationalUnitLabel: "Radiology", organizationalUnitType: "DEPARTMENT" }]);
check("primaryEmail is the first email", p.primaryEmail, "jane.doe@med.cornell.edu");
check("cornell people get the Cornell institution",
  directoryIdentityPayload(cummings).primaryInstitution, "Cornell University");
ok("no middle name -> no middleInitial key at all, rather than an empty one",
  !("middleInitial" in directoryIdentityPayload(cummings).primaryName));

// The guard that keeps the confirm honest: a record that cannot satisfy the mandatory fields
// is not mintable, so assignGate must receive inDirectory:false for it and fall back to the
// pre-existing local-only path instead of promising a mint that would fail on the POST.
check("no family name -> not mintable", directoryIdentityPayload(wang), null);
check("no given name -> not mintable",
  directoryIdentityPayload({ ...staff, givenName: null }), null);
ok("…and the mintable record IS mintable", directoryIdentityPayload(cummings) !== null);

// ---------------------------------------------------------------------------------- 4. preview
console.log("\ntypedCwidPreview — what the curator is told BEFORE they press Assign:");

const R = (directory) => typedCwidPreview({
  status: "resolved", cwid: "kjc39", name: null, hasIdentity: false, directory,
});
check("no directory hit -> the pre-existing local-only warning, unchanged",
  R(null), { text: "→ kjc39: no ReCiter identity — records on this row only", tone: "warn" });
check("mintable directory hit -> says an identity will be created",
  R({ source: "cornell", name: "Kevin J. Cummings", title: "Professor", dept: "CVM - Public and Ecosystem Health DEPT", wcmCwid: null, wcmCwidHasIdentity: false, mintable: true }),
  {
    text: "→ Kevin J. Cummings · Professor, CVM - Public and Ecosystem Health DEPT (Cornell directory)"
      + " — not in ReCiter; assigning creates their identity",
    tone: "warn",
  });
check("bridge -> names the identifier the write will ACTUALLY land on",
  R({ source: "cornell", name: "Alan Wang", title: null, dept: null, wcmCwid: "alw4013", wcmCwidHasIdentity: true, mintable: false }),
  { text: "→ Alan Wang: same person as alw4013 in ReCiter — will assign to alw4013", tone: "warn" });
// Order is load-bearing and mirrors assignGate's: a bridged person must never be offered as a
// mint, or the curator is promised a new identity while the write lands on an existing one.
check("bridge WINS over mintable when both are true",
  R({ source: "cornell", name: "Alan Wang", title: null, dept: null, wcmCwid: "alw4013", wcmCwidHasIdentity: true, mintable: true }),
  { text: "→ Alan Wang: same person as alw4013 in ReCiter — will assign to alw4013", tone: "warn" });
check("an unmintable, unbridged directory hit falls back to the local-only warning",
  R({ source: "wcm", name: "Nameless", title: null, dept: null, wcmCwid: null, wcmCwidHasIdentity: false, mintable: false }),
  { text: "→ kjc39: no ReCiter identity — records on this row only", tone: "warn" });
check("a person ReCiter already knows is unaffected by any of this",
  typedCwidPreview({ status: "resolved", cwid: "aer2006", name: "Tony Rosen", hasIdentity: true }),
  { text: "→ Tony Rosen", tone: "neutral" });

// ------------------------------------------------- 5. person-type vocabulary (2026-09-08)
// The bugs this guards, both found by inspecting records PM had already written to prod:
// `cornell-former postdoc` carried a SPACE where every other reader and writer uses
// `cornell-former-postdoc`, and WCM's codes were prefixed into a parallel vocabulary that no
// cohort filter matches.
console.log("\nperson-type vocabulary — one spelling per concept:");

check("a space becomes a hyphen",
  cornellPersonTypes(["former postdoc"]), ["cornell-former-postdoc"]);
check("and the value is lowercased first",
  cornellPersonTypes(["Retired Faculty"]), ["cornell-retired-faculty"]);
ok("longest-first with removal: 'retired faculty' is not ALSO read as 'faculty'",
  !cornellPersonTypes(["retired faculty"]).includes("cornell-faculty"));
check("but a bare 'faculty' still maps",
  cornellPersonTypes(["faculty"]), ["cornell-faculty"]);
check("a known term wrapped in noise resolves to the known term",
  cornellPersonTypes(["exception - w/sponsor"]), ["cornell-exception"]);
ok("an unknown value still slugifies to a well-formed token",
  cornellPersonTypes(["Visiting Scholar / Guest"]).every((t) => /^cornell-[a-z0-9-]+$/.test(t)));
ok("NOTHING this emits may contain whitespace",
  cornellPersonTypes(["former postdoc", "retired faculty", "exception - w/sponsor",
                      "Visiting Scholar / Guest", "email list"]).every((t) => !/\s/.test(t)));

const wcmTyped = projectWcmPerson({ uid: "aaa1001", weillCornellEduCWID: "aaa1001", sn: "Test",
  weillCornellEduPersonTypeCode: ["academic-faculty-weillfulltime", "affiliate-cornell"] });
check("WCM codes pass through UNPREFIXED — they are already ReCiter's vocabulary",
  wcmTyped.personTypes, ["academic-faculty-weillfulltime", "affiliate-cornell"]);
ok("...so affiliate-cornell, live on 483 people, is not mangled",
  wcmTyped.personTypes.includes("affiliate-cornell"));
check("a typeless ED record still gets a non-empty placeholder (empty hides articles)",
  projectWcmPerson({ uid: "bbb1001", weillCornellEduCWID: "bbb1001", sn: "Bare" }).personTypes,
  ["wcm-directory"]);

const cor = projectCornellPerson({ uid: "zz99", sn: "Test", cornelleduaffiliation: ["former postdoc"] });
check("the campus marker leads every Cornell record — campus scoping keys on it",
  cor.personTypes[0], "cornell-ithaca");
ok("and the projected type is the hyphenated form",
  cor.personTypes.includes("cornell-former-postdoc"));

// ------------------------------------------------- 6. create date + multi-valued departments
// The two fields the results table added. Both fail SILENTLY when wrong — a bad parse renders a
// plausible-looking wrong date, and a missed second department just looks like the person only
// has one — so they are asserted rather than eyeballed.
console.log("\ncreate date — an operational attribute becomes a plain YYYY-MM-DD:");
check("generalizedTime with a trailing Z", ldapDate("20240115123456Z"), "2024-01-15");
check("...and with fractional seconds, as AD writes it", ldapDate("20240115123456.0Z"), "2024-01-15");
check("a bare date with no time still parses", ldapDate("20240115"), "2024-01-15");
check("multi-valued: the first value wins", ldapDate(["20240115123456Z"]), "2024-01-15");
check("absent is null, not a crash", ldapDate(undefined), null);
check("a non-date string is discarded, never half-parsed", ldapDate("not-a-date"), null);
// An 18-digit FILETIME opens with year-like digits ("1330…") that would otherwise render as
// year 1330. The year bound is what rejects it.
check("an AD FILETIME integer is rejected, not read as year 1330",
  ldapDate("133000000000000000"), null);
check("a year before 1970 is not a directory record's creation date", ldapDate("18990101"), null);
check("month 00 is rejected", ldapDate("20240015"), null);

console.log("\ndepartments — a joint appointment is not one department:");
const twoDept = projectWcmPerson({
  uid: "ddd1001", weillCornellEduCWID: "ddd1001", givenName: "Dana", sn: "Two",
  weillCornellEduDepartment: ["Medicine", "Pediatrics"],
});
check("wcm: every value is kept", twoDept.depts, ["Medicine", "Pediatrics"]);
check("...and `dept` stays the first, because the mint writes exactly one", twoDept.dept, "Medicine");
check("no department at all is an empty list, not [null]",
  projectWcmPerson({ uid: "e1", weillCornellEduCWID: "e1", sn: "None" }).depts, []);
const corDept = projectCornellPerson({
  uid: "cd1", sn: "Joint", cornelledudeptname1: "Physics", cornelledudeptname2: "Astronomy",
});
check("cornell: numbered department slots both land", corDept.depts, ["Physics", "Astronomy"]);
// The case-insensitive read is the whole reason this column is not permanently blank.
check("created is read case-INSENSITIVELY — servers differ on how they echo attribute names",
  projectWcmPerson({
    uid: "f1", weillCornellEduCWID: "f1", sn: "Lower", createtimestamp: "20200607080910Z",
  }).created, "2020-06-07");
check("...and the camelCase spelling works too",
  projectWcmPerson({
    uid: "f2", weillCornellEduCWID: "f2", sn: "Camel", createTimestamp: "20200607080910Z",
  }).created, "2020-06-07");
check("...as does Active Directory's whenCreated",
  projectWcmPerson({
    uid: "f3", weillCornellEduCWID: "f3", sn: "AD", whenCreated: "20211130000000.0Z",
  }).created, "2021-11-30");
check("a directory that withholds operational attributes yields null, which is a real answer",
  projectWcmPerson({ uid: "f4", weillCornellEduCWID: "f4", sn: "Quiet" }).created, null);

console.log("\nprimary org — 'found in WCM ED' is not 'works at WCM':");
// ou=people carries NewYork-Presbyterian staff alongside WCM's own. gallric is one of them.
// Deriving the institution from `source` would label every one of them Weill Cornell.
const nyp = projectWcmPerson({
  uid: "gallric", weillCornellEduCWID: "gallric", givenName: "R", sn: "G",
  weillCornellEduPrimaryOrg: "NYP",
});
check("an NYP person in ou=people reports NYP, not the directory they were found in",
  nyp.primaryOrg, "NYP");
ok("...and `source` still says wcm, because that is which directory answered", nyp.source === "wcm");
check("a record with no primary org is null, not a guess",
  projectWcmPerson({ uid: "g1", weillCornellEduCWID: "g1", sn: "None" }).primaryOrg, null);
check("cornell publishes no equivalent", corDept.primaryOrg, null);
// RFC 4512 attribute options. ED really returns `weillCornellEduPrimaryOrganization;affiliate`
// next to the bare form, seen on the 2026-09-09 prod probe — so a key carrying a `;option`
// suffix must still be found, or the column silently empties for whoever has one.
check("an attribute carrying a ;option suffix is still read",
  projectWcmPerson({
    uid: "g2", weillCornellEduCWID: "g2", sn: "Opt",
    "weillCornellEduPrimaryOrg;affiliate": "NYP",
  }).primaryOrg, "NYP");
check("...and so is a create date wearing one",
  projectWcmPerson({
    uid: "g3", weillCornellEduCWID: "g3", sn: "Opt2",
    "createTimestamp;x-foo": "20150505214246Z",
  }).created, "2015-05-05");
// The real gallric values from that probe, end to end.
const gallric = projectWcmPerson({
  uid: "gallric", weillCornellEduCWID: "gallric", sn: "G",
  weillCornellEduPrimaryOrg: "NYP", createTimestamp: "20150505214246Z",
  weillCornellEduPrimaryDepartment: "Emergency Medicine",
  weillCornellEduDepartment: "Emergency Medicine",
});
check("live probe values: NYP", gallric.primaryOrg, "NYP");
check("live probe values: the 2015 create date", gallric.created, "2015-05-05");
check("a primary department that repeats the department is ONE entry, not two",
  gallric.depts, ["Emergency Medicine"]);
check("a primary department that DIFFERS is kept, and leads",
  projectWcmPerson({
    uid: "g4", weillCornellEduCWID: "g4", sn: "Two",
    weillCornellEduPrimaryDepartment: "Medicine", weillCornellEduDepartment: "Pediatrics",
  }).depts, ["Medicine", "Pediatrics"]);

console.log("\nminting an NYP person writes NYP, not Weill Cornell:");
// The bug this closes: institution was derived from which DIRECTORY answered, so every NYP
// person in ou=people minted as "Weill Cornell Medicine" and was then counted as WCM by
// INSTITUTION_BUCKETS.wcm in every institution-grouped report.
const nypMint = directoryIdentityPayload({
  ...nyp, givenName: "Richard", familyName: "Gallagher",
});
check("primaryInstitution is the curated NYP literal, not the WCM one",
  nypMint.primaryInstitution, "New York-Presbyterian Hospital");
check("...and institutions[] agrees with it",
  nypMint.institutions, ["New York-Presbyterian Hospital"]);
// MUST match INSTITUTION_BUCKETS.nyp in authorships.controller.ts exactly — a second spelling
// splits the institution across two buckets in reporting.
ok("the literal is the one the nyp bucket already covers",
  nypMint.primaryInstitution === "New York-Presbyterian Hospital");
check("a WCM person is untouched by the mapping",
  directoryIdentityPayload({
    ...nyp, primaryOrg: "WCM", givenName: "A", familyName: "B",
  }).primaryInstitution, "Weill Cornell Medicine");
check("an UNRECOGNISED org token falls back rather than inventing a vocabulary value",
  directoryIdentityPayload({
    ...nyp, primaryOrg: "SOMETHING-NEW", givenName: "A", familyName: "B",
  }).primaryInstitution, "Weill Cornell Medicine");
check("no org token at all is the pre-existing behaviour",
  directoryIdentityPayload({
    ...nyp, primaryOrg: null, givenName: "A", familyName: "B",
  }).primaryInstitution, "Weill Cornell Medicine");
check("case and padding do not defeat the mapping",
  directoryIdentityPayload({
    ...nyp, primaryOrg: " nyp ", givenName: "A", familyName: "B",
  }).primaryInstitution, "New York-Presbyterian Hospital");

// The whole table, ported from the Institutional Client's getVerbosePrimaryOrganization().
// These literals must stay identical to that switch — the nightly job rewrites the same field on
// the same records, so a divergence here means an author's institution flips spelling depending
// on which system last wrote it.
console.log("\norg table — the same 30 literals the nightly job writes:");
check("MSKCC", institutionForPrimaryOrg("MSKCC"), "Memorial Sloan Kettering Cancer Center");
check("HSS", institutionForPrimaryOrg("HSS"), "Hospital for Special Surgery");
check("WCMC-Q, hyphen and all", institutionForPrimaryOrg("WCMC-Q"),
  "Weill Cornell Medical College in Qatar");
check("NYPQ is NOT folded into NYP", institutionForPrimaryOrg("NYPQ"),
  "New York Presbyterian - Queens");
check("...and NYP is still itself", institutionForPrimaryOrg("NYP"),
  "New York-Presbyterian Hospital");
check("a token with a SPACE in it", institutionForPrimaryOrg("CU GHS"),
  "Cornell University Gannette Health Services");
check("a mixed-case token matches case-insensitively", institutionForPrimaryOrg("cmcithaca"),
  "Cayuga Medical Center of Ithaca");
check("WCMC maps to the College spelling the nightly job uses, not 'Weill Cornell Medicine'",
  institutionForPrimaryOrg("WCMC"), "Weill Cornell Medical College");
check("an unknown token resolves to nothing, so the caller can fall back",
  institutionForPrimaryOrg("NOT-A-REAL-ORG"), null);
check("null in, null out", institutionForPrimaryOrg(null), null);
ok("all 30 IC cases are present", Object.keys(PRIMARY_ORG_INSTITUTION).length === 30);

console.log("\nboth org attributes are read, because ED publishes both:");
check("the bare attribute alone works",
  projectWcmPerson({
    uid: "h1", weillCornellEduCWID: "h1", sn: "A", weillCornellEduPrimaryOrg: "HSS",
  }).primaryOrg, "HSS");
check("the LONG attribute alone works — the one the Institutional Client reads",
  projectWcmPerson({
    uid: "h2", weillCornellEduCWID: "h2", sn: "B", weillCornellEduPrimaryOrganization: "MSKCC",
  }).primaryOrg, "MSKCC");
check("...including when it wears a ;option suffix, as gallric's does",
  projectWcmPerson({
    uid: "h3", weillCornellEduCWID: "h3", sn: "C",
    "weillCornellEduPrimaryOrganization;affiliate": "NYP",
  }).primaryOrg, "NYP");
// If the two disagree, the resolvable one is the useful answer.
check("when the two disagree, the token that maps to an institution wins",
  projectWcmPerson({
    uid: "h4", weillCornellEduCWID: "h4", sn: "D",
    weillCornellEduPrimaryOrg: "GARBAGE", weillCornellEduPrimaryOrganization: "HSS",
  }).primaryOrg, "HSS");
check("if NEITHER maps, the bare attribute is still surfaced rather than dropped",
  projectWcmPerson({
    uid: "h5", weillCornellEduCWID: "h5", sn: "E",
    weillCornellEduPrimaryOrg: "MYSTERY", weillCornellEduPrimaryOrganization: "ALSO-MYSTERY",
  }).primaryOrg, "MYSTERY");
check("...and an unmappable token still falls back to the derived institution on mint",
  directoryIdentityPayload({
    ...nyp, primaryOrg: "MYSTERY", givenName: "A", familyName: "B",
  }).primaryInstitution, "Weill Cornell Medicine");

// ------------------------------------------------------------------- 5. retired cwids (#1012)
// Fixtures are the REAL ED entries, read from ldaps://ed.weill.cornell.edu on 2026-09-09 while
// sizing this. shy2013 and ssy9009 are the reported case: a card offered both as "2 WCM
// homonyms" when ED says they are one human, ssy9009 having superseded shy2013.
console.log("\nretired cwids — a dead identifier is not the same as an ended appointment:");
const shy2013 = {
  uid: "shy2013", weillCornellEduCWID: "shy2013", displayName: "Sharan Sunil Kumar Yadav",
  sn: "Yadav", givenName: "Sharan", mail: "shy2013@qatar-med.cornell.edu",
  weillCornellEduStatus: ["affiliate:expired", "retired-cwid"],
};
const ssy9009 = {
  uid: "ssy9009", weillCornellEduCWID: "ssy9009", displayName: "Sharan Yadav",
  sn: "Yadav", givenName: "Sharan", weillCornellEduPrimaryOrg: "NYP",
  weillCornellEduStatus: ["faculty:expired", "employee:expired", "affiliate:expired"],
  weillCornellEduCWIDRetired: "shy2013",
};
check("a retired-cwid record is flagged", projectWcmPerson(shy2013).retiredCwid, true);
// THE distinction this whole feature turns on. ssy9009 is expired in all three of ED's lifecycle
// senses — not faculty, not an employee, not an affiliate — and is STILL the live cwid for this
// human and still the correct assign target. Blocking on ":expired" would block the replacement
// along with the thing it replaces, and would block most of the emeritus roster besides. Only
// "this identifier is dead" blocks; "this appointment ended" is ordinary, and is precisely the
// history ReCiter exists to attribute.
check("an ALL-expired record is NOT retired — expiry is an appointment ending, not a dead cwid",
  projectWcmPerson(ssy9009).retiredCwid, false);
check("no status attribute at all is not retired",
  projectWcmPerson({ uid: "x1", weillCornellEduCWID: "x1", sn: "Q" }).retiredCwid, false);
check("a lone unrelated status is not retired",
  projectWcmPerson({ uid: "x2", weillCornellEduCWID: "x2", sn: "Q", weillCornellEduStatus: "faculty:expired" }).retiredCwid, false);
check("ED's own casing is not load-bearing",
  projectWcmPerson({ uid: "x3", weillCornellEduCWID: "x3", sn: "Q", weillCornellEduStatus: "Retired-CWID" }).retiredCwid, true);
// The successor pointer lives on the OTHER record, so projection alone cannot fill it in —
// resolveSupersededBy() does, with its own search. Asserting the null here is what stops someone
// "simplifying" that second lookup away on the assumption the flag carries the answer with it.
check("supersededBy is NOT knowable from the retired record itself",
  projectWcmPerson(shy2013).supersededBy, null);
// Cornell publishes `alumni` as a primary AFFILIATION — a former role, not a dead identifier —
// and buildNameFilter deliberately does not exclude those. Blocking them here would silently
// re-impose the exclusion that file argues against, through a different door.
check("a Cornell alumnus is never blocked as retired",
  projectCornellPerson({ uid: "aa1", sn: "R", givenName: "S", cornelleduprimaryaffiliation: "alumni" }).retiredCwid, false);

// The typed-cwid box's own preview. Order matters: the retired branch has to come BEFORE the
// hasIdentity split, because a retired cwid usually still HAS a ReCiter identity — that is what
// makes it look ordinary — and every branch below would then describe a write that cannot happen.
console.log("\nthe typed-cwid preview blocks a retired cwid, ahead of every other branch:");
const retiredTyped = { status: "resolved", cwid: "shy2013", name: "Sharan Sunil Kumar Yadav",
  hasIdentity: true, retiredCwid: true, supersededBy: "ssy9009" };
check("a retired cwid that DOES have an identity is still blocked",
  typedCwidPreview(retiredTyped).blocked, true);
check("...and the replacement is named, not just refused",
  typedCwidPreview(retiredTyped).text, "→ shy2013 is a retired CWID — ssy9009 replaced it. Use ssy9009.");
check("a retired cwid with no successor is blocked too",
  typedCwidPreview({ ...retiredTyped, supersededBy: null }).blocked, true);
// `blocked` is what disables the Assign button, so every LEGITIMATE outcome must leave it unset
// — a mint, a bridge and a local-only record are all unusual, all warned about, and all allowed.
check("a mintable directory hit is warned about but NOT blocked",
  !!typedCwidPreview({ status: "resolved", cwid: "kjc39", name: null, hasIdentity: false,
    directory: { name: "K C", source: "cornell", mintable: true } }).blocked, false);
check("the local-only fallback is not blocked",
  !!typedCwidPreview({ status: "resolved", cwid: "zz9", name: null, hasIdentity: false }).blocked, false);
check("an ordinary resolved identity is not blocked",
  !!typedCwidPreview({ status: "resolved", cwid: "paa2013", name: "Paul Albert", hasIdentity: true }).blocked, false);

// -------------------------------------------------- one human, two directories (#1020)
// Fixtures are the verified ED and Cornell records for the reported case: chs4046 in ou=people
// carries weillCornellEduNetID cjs423 and weillCornellEduPrimaryOrg "Cornell"; the Cornell
// directory has uid cjs423. The name search listed them as two rows.
console.log("\nmerge — a person in both directories is ONE row:");
const wcmDual = (primaryOrg) => projectWcmPerson({
  uid: "chs4046", weillCornellEduCWID: "chs4046", weillCornellEduNetID: "cjs423",
  givenName: "Chris", sn: "Smith", weillCornellEduPrimaryOrg: primaryOrg,
});
const cornellDual = projectCornellPerson({ uid: "cjs423", givenName: "Chris", sn: "Smith" });
check("wcm: the netid is read off the ED record", wcmDual("Cornell").netid, "cjs423");
check("cornell: the netid IS the id", cornellDual.netid, "cjs423");
check("neither projector sets alsoId — only the merge does", [wcmDual("Cornell").alsoId, cornellDual.alsoId], [null, null]);

const ledByCornell = mergeDirectoryPeople([wcmDual("Cornell"), cornellDual]);
check("primaryOrg Cornell -> one row", ledByCornell.length, 1);
check("...led by the Cornell record", [ledByCornell[0].source, ledByCornell[0].id], ["cornell", "cjs423"]);
check("...naming the cwid as alsoId", ledByCornell[0].alsoId, "chs4046");
check("...and carrying it as wcmCwid, so the assign bridge can route the write to the cwid",
  ledByCornell[0].wcmCwid, "chs4046");
check("a retired cwid never merges — its successor guidance is the useful row",
  mergeDirectoryPeople([
    projectWcmPerson({ uid: "old1", weillCornellEduCWID: "old1", sn: "Smith", weillCornellEduNetID: "cjs423",
      weillCornellEduPrimaryOrg: "Cornell", weillCornellEduStatus: "retired-cwid" }), cornellDual,
  ]).map((p) => p.id), ["old1", "cjs423"]);

const ledByWcm = mergeDirectoryPeople([wcmDual("WCMC"), cornellDual]);
check("primaryOrg WCMC -> one row", ledByWcm.length, 1);
check("...led by the WCM record", [ledByWcm[0].source, ledByWcm[0].id], ["wcm", "chs4046"]);
check("...naming the netid as alsoId", ledByWcm[0].alsoId, "cjs423");
check("no primary org at all -> WCM leads too",
  mergeDirectoryPeople([wcmDual(null), cornellDual]).map((p) => [p.id, p.alsoId]), [["chs4046", "cjs423"]]);

const lone = wcmDual("WCMC");
check("a WCM row with a netid but no Cornell counterpart is untouched",
  mergeDirectoryPeople([lone]), [lone]);
check("...as is a Cornell row with no WCM counterpart", mergeDirectoryPeople([cornellDual]), [cornellDual]);
check("rows with no netid pass straight through, in order",
  mergeDirectoryPeople([staff, cummings]).map((p) => p.id), ["abc9001", "kjc39"]);
check("the netid join is case-insensitive",
  mergeDirectoryPeople([
    projectWcmPerson({ uid: "x9", weillCornellEduCWID: "x9", sn: "S", weillCornellEduNetID: "CJS423" }), cornellDual,
  ]).map((p) => [p.id, p.alsoId]), [["x9", "cjs423"]]);

// ------------------------------------------------------ near-miss retry (ReCiterDB #228)
console.log("\nnear-miss retry — a surname one letter off is found by typing less:");
check("each token cut to 5 chars", nearMissQuery("pritha subramanyan"), "prith subra");

console.log("\naffiliation -> department ranking (2026-09-16, five C. Zhangs for a Pulmonary paper):");
const pulm = "Division of Pulmonary and Critical Care Medicine, Weill Cornell Medicine, New York, NY, USA.";
ok("same words in a different order match", affiliationDeptMatch(["Pulmonary Medicine and Critical Care"], pulm));
ok("an unrelated department does not", !affiliationDeptMatch(["Obstetrics and Gynecology"], pulm));
ok("'Weill Cornell Medicine' alone never makes a *Medicine department match",
  !affiliationDeptMatch(["Emergency Medicine"], "Weill Cornell Medicine, New York, NY"));
ok("...but 'Department of Medicine' still meets a dept named Medicine",
  affiliationDeptMatch(["Medicine"], "Department of Medicine, Weill Cornell Medicine"));
ok("structural words carry nothing", !affiliationDeptMatch(["Department"], "Department of Surgery"));
ok("no affiliation, no match", !affiliationDeptMatch(["Surgery"], null));
ok("Rockefeller is an institution, not a department word",
  !affiliationDeptMatch(["Rockefeller Lab"], "Laboratory of Virology, The Rockefeller University, New York"));
const phs = "Department of Population Health Sciences, NewYork-Presbyterian, Weill Cornell, New York, NY, USA.";
ok("'Weill Cornell' without 'Medicine' is still the institution, not a department word",
  !affiliationDeptMatch(["Weill Cornell Medicine"], phs));
ok("the department the byline names does match", affiliationDeptMatch(["Population Health Sciences"], phs));
// KNOWN CEILING, not a target: ED records research staff under the PI's lab (jek4015 is
// "Paul J Christos Lab", a PHS lab). No word is shared, so nothing here can lift her. A
// lab -> PI-department bridge is the upgrade path, once the ED probe says PHS is not also
// carried as a secondary department.
ok("a PI-lab department shares no word with the byline (documented gap)",
  !affiliationDeptMatch(["Paul J Christos Lab"], phs));
check("the tokens a byline contributes, institution and structure removed",
  [...affilTokens(phs)], ["population", "health", "sciences"]);
// ED's displayName carries a staff member's division after " - " (jek4015, 2026-09-16 probe).
const jek = projectWcmPerson({ uid: "jek4015", weillCornellEduCWID: "jek4015", givenName: "Jessica", sn: "Kim",
  displayName: "Jessica Kim - Biostatistics and Epidemiology", weillCornellEduDepartment: "Paul J Christos Lab" });
check("the division suffix leaves the name", jek.name, "Jessica Kim");
check("...and joins the departments, after the primary", jek.depts, ["Paul J Christos Lab", "Biostatistics and Epidemiology"]);
check("a hyphenated surname is not a suffix",
  projectWcmPerson({ uid: "x", givenName: "Ana", sn: "Smith-Jones", displayName: "Ana Smith-Jones" }).name, "Ana Smith-Jones");
ok("with her SOR history unioned in, the byline's department reaches her",
  affiliationDeptMatch([...jek.depts, "Population Health Sciences"], phs));
check("a query that is already short is not retried", nearMissQuery("li wang"), null);

// ---------------------------------------------------------------- SOR title / department
// fillFromSor does live LDAP, so it cannot be unit-tested here. What IS testable without a bind
// is the part that would silently do the wrong thing: the source precedence, and the two guards
// that stop a SOR value overwriting a real ou=people one. Pinned at source level.
//
// Behaviour confirmed end-to-end against prod ED 2026-09-10 (cn=reciter bind):
//   jab4001 (bare)      -> "Volunteer" / Suzanne Cloonan Lab              recovered
//   tyc3001 (bare)      -> "Staff Associate in Reproductive Medicine"     recovered
//   jab9038 (bare, no SOR data) -> null / []                              stays blank
//   xiz4005             -> keeps "Programmer Analyst II", NOT downgraded to a SOR "Volunteer"
//   had4008             -> keeps "Volunteer", NOT downgraded to "Masters Student"
//   alc2033 (complete)  -> untouched
const dirSrc = readFileSync(new URL("../src/lib/directory.ts", import.meta.url), "utf8");
const srcHas = (label, re) => check(label, re.test(dirSrc), true);

srcHas("SOR is queried at its own base — it is a SIBLING of ou=people, unreachable by scope",
  /export const SOR_BASE = "ou=sors,dc=weill,dc=cornell,dc=edu";/);
srcHas("the owner's source precedence, in order: faculty > employees > students > nyp > affiliates > selves",
  /"faculty": 0, "employees": 1, "students": 2, "nyp affiliates": 3, "affiliates": 4, "selves": 5,/);
srcHas("an unrecognised SOR ou sorts last instead of being dropped",
  /SOR_OU_RANK\[\(attrFirst\(e, "ou"\) \?\? ""\)\.toLowerCase\(\)\] \?\? 99/);
srcHas("BOTH objectClasses are asked for — title lives on the ROLE record, not the person record",
  /objectClass=weillCornellEduSORRecord\)\(objectClass=weillCornellEduSORRoleRecord/);
srcHas("ranked by source first, then by recency",
  /rank\(a\) - rank\(b\) \|\| when\(b\)\.localeCompare\(when\(a\)\)/);
srcHas("a real ou=people title is never overwritten by a SOR one",
  /if \(!p\.title\) \{/);
srcHas("...nor a real department",
  /if \(!p\.depts\.length\) \{/);

console.log(`\n${n}/${n} passed\n`);
