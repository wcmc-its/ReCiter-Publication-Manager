import { acceptedDuplicatesHandler } from '../../../../../controllers/db/manualReview.controller'

// GET: works a person has accepted more than once (Duplicate records > Already accepted). The
// answers go through the existing merge, undo and dup-verdict routes.
export default acceptedDuplicatesHandler
