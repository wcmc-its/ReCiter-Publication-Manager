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

// One letter changed, added or dropped: Eduard / Edward. Not on short names, where it is another name.
const oneLetterApart = (a: string, b: string): boolean => {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a.slice(i + 1) === b.slice(i + 1) || a.slice(i) === b.slice(i + 1) || a.slice(i + 1) === b.slice(i);
};
/** Two normalized first names that may be one person's: a nickname, the start of it, or a letter apart. */
export const similarFirst = (a: string, b: string): boolean =>
  a !== b && Math.min(a.length, b.length) > 1
  && (a.startsWith(b) || b.startsWith(a) || nicknamesOf(a).has(b) || oneLetterApart(a, b));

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
 * byline's first name and surname, people on file under a nickname of that first name, people whose
 * accepted papers carry the surname with a similar first name, then the people the matcher held back.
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

  // Accepted papers under the surname, and papers curators assigned here from any source. By the
  // name on the paper, so they also find people whose surname on file is another.
  // ponytail: person_article has no index on that name, so this is a full scan (0.6 s in prod, 15 s
  // on dev's micro) cut off at 2 s; people with the surname on file are read by index below either
  // way. An index on articleAuthorNameLastName would make the limit and that second read needless.
  const last = norm(byline[byline.length - 1]);
  const PAPERS = "SELECT personIdentifier AS id, pmid, doi, articleAuthorNameFirstName AS first, articleAuthorNameLastName AS last "
    + "FROM person_article WHERE userAssertion = 'ACCEPTED' AND articleAuthorNameLastName IN (:surnames)";
  const [scanned, reviewed] = surnames.length ? await Promise.all([
    query(`SET STATEMENT max_statement_time = 2 FOR ${PAPERS}`, { surnames }).catch((e) => {
      console.warn("[authorships] accepted papers by surname:", e?.message);
      return [];
    }),
    query("SELECT COALESCE(resolution_cwid, top_cwid) AS id, wcm_author, pmid, doi, source, external_id FROM authorship_review "
      + "WHERE status IN ('accepted', 'assigned') AND wcm_author LIKE :last",
    { last: `%${likePrefix(byline[byline.length - 1])}` }),
  ]) : [[], []];
  const f0 = norm(first);
  const mayBe = (name: unknown) => norm(firstWord(name)) === f0 || similarFirst(f0, norm(firstWord(name)));
  const ofAuthor = (rows: any[]) => rows.filter((p) => usable(p.id) && mayBe(p.first));
  const found = ofAuthor(scanned);
  const reviewedHere = reviewed.map((r) => ({ ...r, first: r.wcm_author, names: words(r.wcm_author) }))
    .filter((r) => usable(r.id) && r.names.length > 1 && mayBe(r.first) && norm(r.names[r.names.length - 1]) === last);

  // IN (NULL) matches nobody; an empty list is not valid SQL and '' would match blank names.
  const orNobody = (xs: string[]) => (xs.length ? xs : [null]);
  const replacements = { surnames: orNobody(surnames), ids: orNobody([...heldBy.keys(), ...[...found, ...reviewedHere].map((r) => lower(r.id))]) };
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

  const onPapers = [...found, ...(surnames.length && facts.size ? ofAuthor(await query(
    `${PAPERS} AND personIdentifier IN (:ids)`, { ids: [...facts.keys()], surnames })) : [])];
  // The surname in a stored byline: its longest tail that is a surname on file for the person, so
  // a middle initial is not read as part of it, else its last word.
  const surnameOf = (r: any): string => {
    const onFile = new Set((facts.get(lower(r.id)) || []).map((f) => norm(f.last)));
    const tails = r.names.slice(1).map((_: string, i: number) => norm(r.names.slice(i + 1).join("")));
    return tails.find((t: string) => t && onFile.has(t)) ?? tails[tails.length - 1];
  };
  // [id, the first name they published under, papers], most papers first.
  const published = (surname: string, wanted: (f: string) => boolean): [string, string, number][] => {
    const s = norm(surname);
    const count = new Map<string, Map<string, number>>();
    const seen = new Set<string>();
    for (const p of [
      ...onPapers.filter((x) => norm(x.last) === s),
      ...reviewedHere.filter((x) => surnameOf(x) === s),
    ]) {
      const id = lower(p.id), as = firstWord(p.first);
      if (!wanted(norm(as))) continue;
      // One paper once: it sits in both tables once ReCiter has picked up a curator's accept.
      const keys = [p.pmid && `pmid ${p.pmid}`, p.doi && `doi ${lower(p.doi)}`].filter(Boolean).map((k) => `${id} ${k}`);
      if (!keys.length) keys.push(`${id} ${p.source} ${p.external_id}`);
      if (!keys.some((k) => seen.has(k))) {
        const names = count.get(id) || new Map<string, number>();
        count.set(id, names.set(as, (names.get(as) || 0) + 1));
      }
      keys.forEach((k) => seen.add(k));
    }
    return [...count].map(([id, names]): [string, string, number] => {
      const [as, n] = [...names].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
      return [id, as, n];
    }).sort((a, b) => b[2] - a[2] || a[0].localeCompare(b[0]));
  };
  const addPublished = (wanted: (f: string) => boolean, spelling: boolean) => {
    for (const surname of surnames) {    // the longest surname anybody has published under decides
      const people = published(surname, wanted);
      for (const [id, as, n] of people) {
        // The count is by first name and surname, so say so when the middle name disagrees.
        const middle = /^middle_/.test(heldBy.get(id)?.held_reason || "") ? ` · ${heldReason(heldBy.get(id))}` : "";
        add(id, `Published as ${spelling ? as : first} ${surname} on ${n.toLocaleString()} paper${n === 1 ? "" : "s"}${middle}`);
      }
      if (people.length) break;
    }
  };

  // 1. Names on accepted papers.
  addPublished((f) => f === f0, false);

  // 2. Nicknames on file. 3. Similar first names on accepted papers. 4. Everyone else held back.
  const nicknames = nicknamesOf(norm(first));
  const known = new Set(surnames.map(norm));
  for (const [id, fs] of [...facts].sort((a, b) => a[0].localeCompare(b[0]))) {
    const f = fs.find((x) => known.has(norm(x.last)) && nicknames.has(norm(firstWord(x.first))));
    if (f) add(id, nicknameReason(first, firstWord(f.first)));
  }
  addPublished((f) => f !== f0, true);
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
