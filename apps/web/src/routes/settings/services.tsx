import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';

export const Route = createFileRoute('/settings/services')({ component: ServicesPage });

function ServicesPage() {
  return <PageHeader title="Services" />;
}
