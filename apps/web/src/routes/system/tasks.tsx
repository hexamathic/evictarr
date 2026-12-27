import { createFileRoute } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';

export const Route = createFileRoute('/system/tasks')({ component: TasksPage });

function TasksPage() {
  return <PageHeader title="Tasks" />;
}
