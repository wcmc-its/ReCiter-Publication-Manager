// Copied from NICKNAMES in ReCiterDB update/name_score.py, which owns the list: same groups, same
// order. tests/nicknames.test.mjs and the ReCiterDB side compare one SHA-256, so change both
// together. The first name of a group is always a full name, and a name may sit in several groups.
export const NICKNAMES = [
  "michael mike mick",
  "lawrence larry laurence",
  "thomas tom tommy",
  "robert bob rob bobby",
  "william bill will billy liam",
  "james jim jimmy jamie",
  "john jack johnny jon",
  "richard rick dick rich",
  "charles chuck charlie",
  "edward ed ted eddie",
  "joseph joe joey",
  "david dave",
  "daniel dan danny",
  "steven steve stephen",
  "anthony tony",
  "katherine kate kathy katie catherine cathy kathryn katy",
  "elizabeth liz beth betsy eliza lisa",
  "margaret peggy maggie meg",
  "patricia pat patty tricia",
  "susan sue suzanne",
  "jennifer jen jenny",
  "christopher chris kris",
  "matthew matt",
  "andrew andy drew",
  "gregory greg",
  "jeffrey jeff geoffrey geoff",
  "kenneth ken kenny",
  "ronald ron",
  "donald don",
  "timothy tim",
  "benjamin ben",
  "samuel sam",
  "alexander alex sasha",
  "nicholas nick nicolas",
  "natalie natalya natalia",
  "judith judy",
  "deborah deb debbie debra",
  "rebecca becky",
  "victoria vicky tori",
  "theodore ted theo",
  "gerald jerry gerry",
  "peter pete",
  "frederick fred",
  "philip phil",
  "raymond ray",
  "leonard len",
  "walter walt",
  "barbara barb",
  "cynthia cindy",
  "pamela pam",
  "sandra sandy",
  "jacqueline jackie",
  "jessica jess",
  "abigail abby",
  "madeline maddie",
  "isabelle isabella bella",
  "olivia olive",
  "francis frank",
  "henry hank harry",
  "albert al",
  "allen alan allan",
  "stephanie steph",
  "valerie val",
  "virginia ginny",
  "jonathan jon",
];

// Names in the list that are full names too although they do not lead their group.
const ALSO_FULL = new Set(("laurence stephen catherine kathryn suzanne geoffrey nicolas alan allan debra natalya natalia "
  + "isabella olive lisa sasha").split(" "));
// In one group, but short for a different name in it (Geoff for Geoffrey) or in another (Jon for Jonathan).
const NOT_SHORT_FOR = new Set(["jon john", "geoff jeffrey", "jeff geoffrey"]);

/** Lower-case first names that go with `first`: every other name in its groups. */
export const nicknamesOf = (first: string): Set<string> => {
  const f = first.toLowerCase();
  const out = new Set(NICKNAMES.map((g) => g.split(" ")).filter((g) => g.includes(f)).flat());
  out.delete(f);
  return out;
};

const isFull = (n: string) => ALSO_FULL.has(n) || NICKNAMES.some((g) => g.split(" ")[0] === n);
const isShortFor = (a: string, b: string) =>
  !isFull(a) && isFull(b) && a.length < b.length && !NOT_SHORT_FOR.has(`${a} ${b}`);

/** "Larry is a short form of Lawrence" where that is true, else "Jack and John can be the same name". */
export const nicknameReason = (a: string, b: string): string => {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()];
  if (isShortFor(x, y)) return `${a} is a short form of ${b}`;
  if (isShortFor(y, x)) return `${b} is a short form of ${a}`;
  return `${a} and ${b} can be the same name`;
};
