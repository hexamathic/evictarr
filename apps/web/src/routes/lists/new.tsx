import { createFileRoute } from '@tanstack/react-router';
import { ListEditor } from '@/components/list-editor';
import { PageHeader } from '@/components/page';

export const Route = createFileRoute('/lists/new')({ component: NewListPage });

function NewListPage() {
  return (
    <div>
      <PageHeader
        title="New list"
        description="Define which items belong on the list. The preview updates as you edit."
      />
      <ListEditor />
    </div>
  );
}
