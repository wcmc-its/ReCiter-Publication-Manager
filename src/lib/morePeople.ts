// "Find more people" on an /authorships row: people the matcher did not suggest, each with the
// reason they are worth a look. Read-only. The answer goes into the lookup's result list and
// nowhere else: "None of these" and Reject act on candidate_cwids_json, which nothing here touches.
import { nicknameReason, nicknamesOf } from "./nicknames";

/** Runs one SELECT with named replacements and returns its rows. */
export type Query = (sql: string, replacements: Record<string, unknown>) => Promise<any[]>;

export interface MorePerson {
  id: string; name: string; reason: string; title: string | null; dept: string | null;
  org: string | null; personType: string | null; cornell: boolean;
}
interface Held { cwid: string; name?: string; dept?: string; title?: string; person_type?: string; campus?: string; held_reason?: string }

const HELD_REASON: Record<string, string> = {
  middle_differs: "Middle initial differs",
  middle_unknown: "No middle name on file to compare",
  prefix: "First name only starts the same",
  spelling: "First name is spelled differently",
  nickname: "One first name is a nickname for the other",
  first_differs: "Different first name",
};
const heldReason = (h?: Held): string => HELD_REASON[h?.held_reason || ""] || "Name does not fully match";

// person_article and person also hold the external validation sites' people (usc_…, fredhutch_…).
// The lookup and assign routes refuse their ids by the same shape.
const usable = (id: unknown): boolean => /^[A-Za-z0-9]{1,32}$/.test(String(id || ""));
const lower = (id: unknown) => String(id || "").trim().toLowerCase();
const norm = (s: unknown) => String(s || "").normalize("NFD").replace(/[^A-Za-z]/g, "").toLowerCase();
const words = (s: unknown) => String(s || "").trim().split(/\s+/).filter(Boolean);
const firstWord = (s: unknown) => words(s)[0] || "";
const likePrefix = (s: string) => `${s.replace(/[\\%_]/g, "\\$&")}%`;

/** The people held back on a row, best first, without anyone already on its card. */
export const heldPeople = (json: unknown, onCard: string[]): Held[] => {
  let list: unknown;
  try { list = JSON.parse(String(json || "[]")); } catch { return []; }
  const seen = new Set(onCard.map(lower));
  return (Array.isArray(list) ? list : []).filter((h) => {
    if (!usable(h?.cwid) || seen.has(lower(h.cwid))) return false;
    seen.add(lower(h.cwid));
    return true;
  });
};

// held_candidates_json (ReCiterDB v3.27) is read here and is not in the AuthorshipReview model,
// because one missing model column breaks every query on the table. On a database without the
// column (MariaDB error 1054) nobody was held.
export const heldJsonById = async (query: Query, ids: number[]): Promise<Record<string, string | null>> => {
  if (!ids.length) return {};
  try {
    const rows = await query("SELECT id, held_candidates_json FROM authorship_review WHERE id IN (:ids)", { ids });
    return Object.fromEntries(rows.map((r) => [String(r.id), r.held_candidates_json]));
  } catch (e: any) {
    if ((e?.original?.errno ?? e?.errno) === 1054) return {};
    throw e;
  }
};

/**
 * In order, each person once and nobody from `onCard`: people whose accepted papers carry the
 * byline's first name and surname, people on file under a nickname of that first name, then the
 * people the matcher held back.
 */
export async function findMorePeople(
  row: { id: number; wcm_author?: string | null }, onCard: string[], query: Query,
): Promise<MorePerson[]> {
  const held = heldPeople((await heldJsonById(query, [row.id]))[String(row.id)], onCard);
  const heldBy = new Map(held.map((h) => [lower(h.cwid), h]));

  const byline = words(row.wcm_author);
  const first = byline[0] || "";
  // A stored byline is one string, so any tail may be the surname ("Ana De La Cruz"). A first
  // name of one letter is no evidence, as in the matcher's prior_names.
  const surnames = norm(first).length > 1 ? byline.slice(1).map((_, i) => byline.slice(i + 1).join(" ")).filter(norm) : [];

  // Papers curators assigned here, any source. Also finds people who publish under a surname
  // that is not the one on file for them.
  const reviewed = surnames.length ? await query(
    "SELECT COALESCE(resolution_cwid, top_cwid) AS id, wcm_author, pmid, doi, source, external_id FROM authorship_review "
    + "WHERE status IN ('accepted', 'assigned') AND wcm_author LIKE :first", { first: likePrefix(first) }) : [];
  const reviewedHere = reviewed.map((r) => ({ ...r, names: words(r.wcm_author) }))
    .filter((r) => usable(r.id) && r.names.length > 1 && norm(r.names[0]) === norm(first)
      && norm(r.names[r.names.length - 1]) === norm(byline[byline.length - 1]));

  // IN (NULL) matches nobody; an empty list is not valid SQL and '' would match blank names.
  const orNobody = (xs: string[]) => (xs.length ? xs : [null]);
  const replacements = { surnames: orNobody(surnames), ids: orNobody([...heldBy.keys(), ...reviewedHere.map((r) => lower(r.id))]) };
  const [persons, identities] = surnames.length || held.length ? await Promise.all([
    query("SELECT personIdentifier AS id, firstName AS first, middleName AS middle, lastName AS last, title, "
      + "primaryOrganizationalUnit AS dept, primaryInstitution AS org FROM person "
      + "WHERE lastName IN (:surnames) OR personIdentifier IN (:ids)", replacements),
    query("SELECT cwid AS id, givenName AS first, middleName AS middle, surname AS last, primaryTitle AS title, "
      + "primaryAcademicDepartment AS dept, primaryOrg AS org FROM identity "
      + "WHERE surname IN (:surnames) OR cwid IN (:ids)", replacements),
  ]) : [[], []];
  const facts = new Map<string, any[]>();
  for (const p of [...persons, ...identities]) {
    if (usable(p.id)) facts.set(lower(p.id), [...(facts.get(lower(p.id)) || []), p]);
  }

  const reasons = new Map<string, string>();
  const card = new Set(onCard.map(lower));
  const add = (id: string, reason: string) => { if (!card.has(id) && !reasons.has(id)) reasons.set(id, reason); };

  // 1. Names on accepted papers.
  const papers = surnames.length && facts.size ? await query(
    // personIdentifier is the index that serves this; there is none on the author's name.
    "SELECT personIdentifier AS id, pmid, doi, articleAuthorNameFirstName AS first, articleAuthorNameLastName AS last "
    + "FROM person_article WHERE personIdentifier IN (:ids) AND userAssertion = 'ACCEPTED' "
    + "AND articleAuthorNameLastName IN (:surnames) AND articleAuthorNameFirstName LIKE :first",
    { ids: [...facts.keys()], surnames, first: likePrefix(first) }) : [];
  // The surname in a stored byline: its longest tail that is a surname on file for the person, so
  // a middle initial is not read as part of it, else its last word.
  const surnameOf = (r: any): string => {
    const onFile = new Set((facts.get(lower(r.id)) || []).map((f) => norm(f.last)));
    const tails = r.names.slice(1).map((_: string, i: number) => norm(r.names.slice(i + 1).join("")));
    return tails.find((t: string) => t && onFile.has(t)) ?? tails[tails.length - 1];
  };
  const onPapers = papers.filter((p) => norm(firstWord(p.first)) === norm(first));
  for (const surname of surnames) {      // the longest surname anybody has published under decides
    const s = norm(surname);
    const count = new Map<string, number>();
    const seen = new Set<string>();
    for (const p of [
      ...onPapers.filter((x) => norm(x.last) === s),
      ...reviewedHere.filter((x) => surnameOf(x) === s),
    ]) {
      const id = lower(p.id);
      // One paper once: it sits in both tables once ReCiter has picked up a curator's accept.
      const keys = [p.pmid && `pmid ${p.pmid}`, p.doi && `doi ${lower(p.doi)}`].filter(Boolean).map((k) => `${id} ${k}`);
      if (!keys.length) keys.push(`${id} ${p.source} ${p.external_id}`);
      if (!keys.some((k) => seen.has(k))) count.set(id, (count.get(id) || 0) + 1);
      keys.forEach((k) => seen.add(k));
    }
    if (!count.size) continue;
    for (const [id, n] of [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      // The count is by first name and surname, so say so when the middle name disagrees.
      const middle = /^middle_/.test(heldBy.get(id)?.held_reason || "") ? ` · ${heldReason(heldBy.get(id))}` : "";
      add(id, `Published as ${first} ${surname} on ${n.toLocaleString()} paper${n === 1 ? "" : "s"}${middle}`);
    }
    break;
  }

  // 2. Nicknames. 3. Everyone else the matcher held back.
  const nicknames = nicknamesOf(norm(first));
  const known = new Set(surnames.map(norm));
  for (const [id, fs] of [...facts].sort((a, b) => a[0].localeCompare(b[0]))) {
    const f = fs.find((x) => known.has(norm(x.last)) && nicknames.has(norm(firstWord(x.first))));
    if (f) add(id, nicknameReason(first, firstWord(f.first)));
  }
  held.forEach((h) => add(lower(h.cwid), heldReason(h)));

  return [...reasons].map(([id, reason]) => {
    const h = heldBy.get(id);
    const fs = facts.get(id) || [];
    // `person` first: its name is the one on bylines (see identityLabel).
    const pick = (key: string): string | null => fs.map((f) => String(f[key] || "").trim()).find(Boolean) || null;
    const named = fs.find((f) => f.first && f.last);
    // `person` calls a department an organizational unit, so the roster's own field wins.
    const dept = [...fs].reverse().map((f) => String(f.dept || "").trim()).find(Boolean);
    return {
      id, reason,
      name: h?.name || (named ? [named.first, named.middle, named.last].map((x) => String(x || "").trim()).filter(Boolean).join(" ") : id),
      title: h?.title || pick("title"), dept: h?.dept || dept || null, org: pick("org"),
      personType: h?.person_type || null,
      cornell: h?.campus === "cornell-ithaca" || pick("org") === "Cornell University",
    };
  });
}

/** The lookup's `matches`, in the shape its directory search sends. */
export const moreMatches = (people: MorePerson[], onCard: string[], known: Set<string>, retired: Map<string, string | null>) => {
  const listed = new Set([...onCard, ...people.map((p) => p.id)].map(lower));
  return people
    // A retired CWID whose replacement is on the card or in this list is the same person twice.
    .filter((p) => !listed.has(lower(retired.get(p.id) || "")))
    .map((p) => ({
      id: p.id, source: p.cornell ? "cornell" : "wcm", name: p.name, reason: p.reason,
      title: p.title, dept: p.dept, depts: p.dept ? [p.dept] : [], primaryOrg: p.org || "—",
      personTypes: p.personType ? [p.personType] : [],
      hasIdentity: known.has(p.id), retiredCwid: retired.has(p.id), supersededBy: retired.get(p.id) ?? null,
    }));
};
