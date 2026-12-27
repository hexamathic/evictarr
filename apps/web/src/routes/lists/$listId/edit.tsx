import { createFileRoute } from '@tanstack/react-router';
import { ListEditor } from '@/components/list-editor';
import { PageHeader } from '@/components/page';
import { useList } from '@/hooks/lists';

export const Route = createFileRoute('/lists/$listId/edit')({ component: EditListPage });

function EditListPage() {
  const { listId } = Route.useParams();
  const { data, error } = useList(Number(listId));
  return (
    <div>
      <PageHeader title={data ? `Edit ${data.name}` : 'Edit list'} />
      {error && <p className="px-6 text-destructive">{error.message}</p>}
      {data && <ListEditor key={data.id} list={data} />}
    </div>
  );
}
