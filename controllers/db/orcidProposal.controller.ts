import type { NextApiRequest, NextApiResponse } from "next";
import { Op, QueryTypes } from "sequelize";
import { getToken } from "next-auth/jwt";
import models from "../../src/db/sequelize";
import sequelize from "../../src/db/db";
import { lookupDirectoryPerson } from "../../src/lib/directory";
import { errorInfo, isMissingTable } from "../../src/lib/authorshipFeedback";
import { createOrcidProposalHandler, type ProposalStore, type ScholarActiveRow, type Subject } from "../../src/lib/orcidProposal";

// "Send to Scholars" on the /authorships ORCID panel. The rules live in src/lib/orcidProposal.ts;
// this file only wires reciterdb, the session and the directory into them. Sequelize errors carry
// bound values, so only errorInfo() is ever logged.

const personRow = async (cwid: string): Promise<any | null> =>
  models.Person.findOne({
    where: { personIdentifier: cwid },
    attributes: ["personIdentifier", "firstName", "middleName", "lastName", "title", "primaryOrganizationalUnit"],
    raw: true, logging: false,
  });

const fullName = (p: any): string | null =>
  [p?.firstName, p?.middleName, p?.lastName].map((v) => String(v || "").trim()).filter(Boolean).join(" ") || null;

const store: ProposalStore = {
  async facts(cwid, orcid) {
    const [proposal, decisions] = await Promise.all([
      models.RpmOrcidProposal.findOne({ where: { orcid }, raw: true, logging: false }),
      models.ScholarsPersonOrcid.findAll({ where: { [Op.or]: [{ cwid }, { orcid }] }, raw: true, logging: false }),
    ]);
    // scholar_active predates this feature; on a reciterdb without it (some dev copies) nobody is a
    // live scholar, which is what the table being empty would say too.
    let scholarActive: ScholarActiveRow[] = [];
    try {
      scholarActive = await sequelize.query(
        "SELECT `cwid`, `orcid` FROM `scholar_active` WHERE `cwid` = :cwid OR `orcid` = :orcid",
        { replacements: { cwid, orcid }, type: QueryTypes.SELECT, logging: false },
      ) as ScholarActiveRow[];
    } catch (e) {
      if (!isMissingTable(e)) throw e;
      console.log("[orcidProposal] scholar_active missing; treating as empty");
    }
    return { proposal: (proposal as any) ?? null, decisions: decisions as any[], scholarActive };
  },
  async insert(row) {
    await models.RpmOrcidProposal.create(row as any, { logging: false });
  },
  async refresh(cwid, orcid, v) {
    await models.RpmOrcidProposal.update(v, { where: { cwid, orcid }, logging: false });
  },
  async replace(oldCwid, row) {
    await sequelize.transaction(async (transaction) => {
      await models.RpmOrcidProposal.destroy({ where: { cwid: oldCwid, orcid: row.orcid }, transaction, logging: false });
      await models.RpmOrcidProposal.create(row as any, { transaction, logging: false });
    });
  },
  async remove(cwid, orcid) {
    await models.RpmOrcidProposal.destroy({ where: { cwid, orcid }, logging: false });
  },
  async personName(cwid) {
    return fullName(await personRow(cwid));
  },
};

// The person RPM assigned: their `person` row (written when they were assigned), else the directory.
async function subject(cwid: string): Promise<Subject | null> {
  const p = await personRow(cwid);
  if (p && fullName(p)) return { name: fullName(p), title: p.title ?? null, department: p.primaryOrganizationalUnit ?? null };
  try {
    const d = await lookupDirectoryPerson(cwid);
    if (d) return { name: d.name || null, title: d.title ?? null, department: d.dept ?? null };
  } catch (e) {
    const { name, code } = errorInfo(e);
    console.log(`[orcidProposal] directory lookup failed name=${name} code=${code}`);
  }
  return null;
}

const handle = createOrcidProposalHandler({
  env: process.env,
  // The REAL signed-in person's token, as for "Report a problem": a proposal is the curator's own act.
  token: (req) => getToken({ req, secret: process.env.NEXTAUTH_SECRET }),
  store,
  subject,
});

export const orcidProposal = (req: NextApiRequest, res: NextApiResponse) => handle(req, res);
