// Which of the "assign" paths runs for a curator-typed person identifier, given what the
// server just found out about it. Pure and dependency-free ONLY so the branch table is
// directly assertable (scripts/check-assign-gate.mjs): every branch it selects over in
// authorships.controller.ts ends in a DynamoDB / ReCiter / MySQL write, so the table cannot
// be exercised in place without doing damage.
//
//   confirm_no_identity   ReCiter has never heard of them, and neither directory has → 422,
//                         ask once (#925)
//   local_only            …confirmed → resolve the row, write nothing downstream (#925)
//   mint_and_write        ReCiter has never heard of them but a DIRECTORY has → POST
//                         /reciter/identity/ from the directory record, then fall through to
//                         the authoritative write. No confirm: creating an identity is cheap
//                         and the curator already picked the person from a named directory
//                         row (user decision 2026-09-20; the confirm_mint 422 it replaces was
//                         a nag)
//   confirm_off_candidate a real person the AAR producer did not propose → 422, ask once and
//                         NAME them, because confirming writes their real publication record
//   write                 the unchanged authoritative assign (on-candidate, or confirmed)
export type AssignGate =
  | "confirm_no_identity" | "local_only"
  | "mint_and_write"
  | "confirm_off_candidate" | "write";

export function assignGate(o: {
  offCandidate: boolean;         // chosen cwid is neither top_cwid nor in candidate_cwids_json
  hasIdentity: boolean;          // reciterIdentitySet() found a named `person` row for it
  inDirectory: boolean;          // WCM ED / Cornell Ithaca knows them (src/lib/directory.ts)
  confirmNoIdentity: boolean;    // client re-sent confirmNoIdentity:"true"
  confirmOffCandidate: boolean;  // client re-sent confirmOffCandidate:"true"
}): AssignGate {
  // Absence of identity dominates, and is asked first: it decides whether ANY downstream
  // write is possible at all. Its confirmation deliberately does not stand in for the
  // off-candidate one — they warn about opposite consequences ("nothing is written" vs
  // "something IS written to a person you didn't pick from a list").
  //
  // A directory hit splits that branch in two, and the split is the point of the feature.
  // "No identity" used to mean "no downstream write is POSSIBLE" — true only because nothing
  // could create one. A live directory record makes it possible, so the same keystrokes now
  // reach a real attribution instead of a local-only note nothing downstream can see. Measured
  // 2026-09-07: 67 people / 255 rows are already sitting in that local-only state, and at least
  // 6 of them resolve in the Cornell directory right now (kjc39 = Kevin J. Cummings, Professor,
  // CVM Public and Ecosystem Health).
  //
  // The directory branch asks nothing: confirmNoIdentity is ignored there, so a client that
  // still re-sends it after a 422 lands in the same place.
  if (!o.hasIdentity) {
    if (o.inDirectory) return "mint_and_write";
    return o.confirmNoIdentity ? "local_only" : "confirm_no_identity";
  }
  if (o.offCandidate && !o.confirmOffCandidate) return "confirm_off_candidate";
  return "write";
}

// Same rule as src/utils/canonicalCwid.ts, inlined because this file stays dependency-free (see
// the header); tests/canonicalCwid.test.mjs asserts the two agree.
// Java String.strip() whitespace (NOT JS trim(): that also strips U+00A0/U+2007/U+202F/U+FEFF
// and keeps U+001C-U+001F), and a case-insensitive cohort prefix of which only the prefix is
// lowercased -- i.e. ReCiter's UidCanonicalizer.
const EXTERNAL_COHORT = /^(?:usc|fh|fredhutch|uc[a-z]+)_/i;
const JAVA_WS = /^[\t\n\v\f\r\x1c-\x20\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+|[\t\n\v\f\r\x1c-\x20\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]+$/g;
export function toCanonicalCwid(typed: string): string {
  const t = typed.replace(JAVA_WS, '');
  const prefix = EXTERNAL_COHORT.exec(t);
  return prefix ? prefix[0].toLowerCase() + t.slice(prefix[0].length) : t.toLowerCase();
}

// The identifier every write below lands in, for a cwid a curator typed by hand. Pure for the
// same reason assignGate is: it picks which Identity record every write below lands in.
//
// `found` is what reciterIdentitySet() returned for [typed, typed.toLowerCase()]. DynamoDB keys
// are byte-exact while every WCM identifier that matters is lowercase, so a curator who
// capitalises would otherwise miss an identity that is plainly there.
//
// The CANONICAL form (src/utils/canonicalCwid.ts: trimmed, lowercase unless an external-cohort
// id) always wins, including over a byte-exact hit on a mixed-case twin. That reverses the
// 2026-08-29 ordering, which let a byte-exact `DLAMB` / `Arn4002` beat its lowercase twin because
// the mixed-case record was then often the live one. The 11-18 cwid-normalization cleanup merged
// those records into their canonical uid and deleted the mixed-case ones (this ships after it),
// and every write boundary now converts on the way in -- writeGoldStandard, mintIdentity and
// appendFeedbackLog canonicalize again themselves -- so a write must never land on, or
// re-create, a mixed-case key. ('Kym9003' / 'kym9003', two different people, is settled by that
// cleanup too, not here.) A mixed-case record the cleanup missed is therefore NOT found: the
// assign treats the canonical uid as having no identity (directory mint or local-only), which is
// recoverable, where writing gold standard under a key with no Identity would be a silent orphan.
// `found` stays in the signature so callers keep asking DynamoDB for exactly this form.
export function canonicalCwid(typed: string, found: Set<string>): string {
  return toCanonicalCwid(typed);
}

// The non-chosen homonyms on a multi-candidate row, i.e. the candidates an assign should
// record a REJECTION for. Assigning one of N proposed homonyms is not only "this person wrote
// it" — it is also "the other N-1 did not", which is exactly what a homonym row means: one of
// these people wrote it and the curator has just said which. That judgment was being discarded
// (verified across 8 recent assigns on 2026-08-29: nothing written for the others in
// GoldStandard, in AdminFeedbackLog, or in person_article). Sibling authorship ROWS for other
// WCM authors on the same paper are a different thing entirely and stay open — 4,338 of them
// on papers that already have a resolution — because "someone else also wrote this paper" is
// not "this person didn't".
//
// Pure, and deliberately shared by BOTH the assign write and the reopen undo, so that "reopen
// reverses exactly what assign wrote" holds by construction instead of by two hand-kept lists.
// reopen passes hasAccepted: () => false: a candidate the write skipped for having already
// accepted the pmid then gets a DELETE too, which is a no-op (the pmid sits in their
// knownpmids, and a rejected-DELETE only ever touches rejectedpmids). Undoing a superset that
// reduces to the written set is the safe direction — re-checking accepted at reopen would
// instead STRAND a rejection for anyone who accepted the article after the assign.
// ponytail: the undo is recomputed, not recorded, so reopen also deletes a rejection the person
// had made themselves on their own /curate page before the assign ever ran — it can't tell the
// two apart. Exposure today is zero (0 of the 219 pairs in the resolved backlog were already
// rejected on 2026-08-29), and `case "reject"`/reopen has carried the identical over-reach since
// PR-1. Ceiling: recomputation. Upgrade path: have the assign stash the cwids it actually wrote
// on the row (there is already a `note` column) and have reopen undo from that list instead.
export function homonymRejections(o: {
  isScopus: boolean;        // scopus rows carry no pmid and gold standard is PMID-keyed, so
                            // there is nothing to reject — same precedent as case "reject",
                            // where a scopus reject is a local dismissal and never a GS write
  singleCandidate: boolean; // one proposed candidate is no homonym judgment: assigning
                            // elsewhere says the producer's single guess was wrong, not that
                            // a set of look-alikes has been narrowed to one
  candidates: string[];     // candidateCwidsFromRow(row) — top_cwid + candidate_cwids_json
  target: string;           // the identity being assigned, canonical (see canonicalCwid)
  hasIdentity: (cwid: string) => boolean; // ReCiter knows the uid. A gold-standard write for
                            // one it doesn't does NOT 404: POST /reciter/goldstandard validates
                            // only uid != null and returns 200, creating an ORPHAN GoldStandard
                            // row no Identity and no PM view ever reads. Failing open here
                            // writes garbage SILENTLY, which is why the skip exists. (The 404
                            // belongs to ExternalArticleController — the scopus lane, not this.)
                            // — 65 of the 219 backfill targets (39 distinct people) are these
  hasAccepted: (cwid: string) => boolean; // their knownpmids already contains this pmid; never
                            // tell ReCiter someone both wrote and didn't write a paper
}): string[] {
  if (o.isScopus || o.singleCandidate) return [];
  return o.candidates.filter((c) => c !== o.target && o.hasIdentity(c) && !o.hasAccepted(c));
}

/**
 * Who a Reject records "not mine" for: `targets` without the people the matcher marked
 * `directory_only` (in Cornell's directory, on no roster; ReCiterDB AAR_CORNELL_FORMER) that
 * ReCiter has no identity for. Nobody else is left out: a rejection for any other person without
 * an identity is kept on purpose, for when they get one.
 */
export function rejectionTargets(targets: string[], candidatesJson: unknown, hasIdentity: (cwid: string) => boolean): string[] {
  const only = new Set(directoryOnly(candidatesJson));
  return targets.filter((c) => !only.has(c.toLowerCase()) || hasIdentity(c));
}

/** Lower-cased ids of a row's `directory_only` candidates. */
export function directoryOnly(candidatesJson: unknown): string[] {
  try {
    const list = JSON.parse(String(candidatesJson || "[]"));
    return (Array.isArray(list) ? list : []).filter((c) => c?.directory_only && c.cwid).map((c) => String(c.cwid).toLowerCase());
  } catch { return []; }
}
