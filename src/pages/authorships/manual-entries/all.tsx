import { AppLayout } from "../../../components/layouts/AppLayout"
import ManuallyAdded from "../../../components/elements/ManualReview/ManuallyAdded"

// Under /authorships so the middleware's Curator_All / Superuser gate covers it.
const ManuallyAddedPage = () => <ManuallyAdded />

ManuallyAddedPage.getLayout = (page) => (
    <AppLayout>{page}</AppLayout>
);

export default ManuallyAddedPage;
