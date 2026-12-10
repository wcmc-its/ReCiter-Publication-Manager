import { orcidProposal } from "../../../../../controllers/db/orcidProposal.controller"
import type { NextApiRequest, NextApiResponse } from 'next'
import { reciterConfig } from '../../../../../config/local'
import { proposalFlagOn } from '../../../../lib/orcidProposal'

// GET/POST/DELETE /api/db/authorships/orcid-proposal — "Send to Scholars" on the ORCID panel.
// ORCID_PROPOSAL=on or 404. Then the same backendApiKey gate as every authorships route (the
// next-auth middleware already refused a request without a session); the controller requires
// Curator_All or Superuser on the real signed-in user.
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (!proposalFlagOn(process.env)) return res.status(404).json({ message: 'Not found' })
    if (req.headers.authorization === undefined) return res.status(400).send("Authorization header is needed")
    if (req.headers.authorization !== reciterConfig.backendApiKey) return res.status(401).send("Authorization header is incorrect")
    await orcidProposal(req, res)
}
