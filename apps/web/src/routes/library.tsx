import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';

export const Route = createFileRoute('/library')({ component: LibraryPage });

function LibraryPage() {
  return <PageHeader title="Library" />;
}
