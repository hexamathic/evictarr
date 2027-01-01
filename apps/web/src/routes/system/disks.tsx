import { createFileRoute, Link } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';
import { Card } from '@/components/ui/card';
import { DisksView, HISTORY_DAYS } from '@/components/disks-view';
import { useDiskHistory, useDisks } from '@/hooks/disks';
import { useServices } from '@/hooks/services';
import { formatRelative } from '@/lib/format';

export const Route = createFileRoute('/system/disks')({ component: DisksPage });

function DisksPage() {
  const disks = useDisks();
  const history = useDiskHistory(HISTORY_DAYS);
  const { data: services } = useServices();
  const hasArr = services?.some((s) => (s.type === 'sonarr' || s.type === 'radarr') && s.enabled);

  return (
    <div className="pb-8">
      <PageHeader
        title="Disks"
        description={
          <>
            Free space as Sonarr and Radarr see it. Media disks hold a root folder.
            {disks.data && <> Updated {formatRelative(disks.data.fetchedAt)}.</>}
          </>
        }
      />
      <div className="px-6">
        {services && !hasArr ? (
          <Card className="p-6 text-sm text-muted-foreground">
            No Sonarr or Radarr is configured.{' '}
            <Link to="/settings/services" className="text-primary hover:underline">
              Add one in Settings &gt; Services
            </Link>{' '}
            to see its disks.
          </Card>
        ) : disks.isError ? (
          <Card className="p-6 text-sm text-destructive">{disks.error.message}</Card>
        ) : disks.data ? (
          <DisksView data={disks.data} history={history.data ?? []} />
        ) : (
          <div className="text-sm text-muted-foreground">Loading…</div>
        )}
      </div>
    </div>
  );
}
