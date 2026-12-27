import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';

export const Route = createFileRoute('/settings/general')({ component: GeneralPage });

function GeneralPage() {
  return <PageHeader title="General" />;
}
