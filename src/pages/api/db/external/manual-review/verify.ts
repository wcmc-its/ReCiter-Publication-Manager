import { manualVerifyHandler } from '../../../../../../controllers/db/manualReview.controller'

// POST {ids[], verified?: boolean}: mark manual records verified (or not), with an audit event.
export default manualVerifyHandler
