import { AppLayout } from "../../components/layouts/AppLayout"
import ManualReview from "../../components/elements/ManualReview/ManualReview"

// Under /authorships so the middleware's Curator_All / Superuser gate covers it.
const ManualEntriesPage = () => <ManualReview />

ManualEntriesPage.getLayout = (page) => (
    <AppLayout>{page}</AppLayout>
);

export default ManualEntriesPage;
