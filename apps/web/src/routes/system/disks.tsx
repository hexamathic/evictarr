import { createFileRoute, Link } from '@tanstack/react-router';
import { toast } from 'sonner';
import { PageHeader } from '@/components/page';
import { Card } from '@/components/ui/card';
import { DisksView, HISTORY_DAYS } from '@/components/disks-view';
import { useDiskHistory, useDisks, usePinDisk } from '@/hooks/disks';
import { useServices } from '@/hooks/services';
import { formatRelative } from '@/lib/format';

export const Route = createFileRoute('/system/disks')({ component: DisksPage });

function DisksPage() {
  const disks = useDisks();
  const history = useDiskHistory(HISTORY_DAYS);
  const { data: services } = useServices();
  const pin = usePinDisk();
  const hasArr = services?.some((s) => (s.type === 'sonarr' || s.type === 'radarr') && s.enabled);

  return (
    <div className="pb-8">
      <PageHeader
        title="Disks"
        description={
          <>
            Free space as Sonarr and Radarr see it, grouped by disk. Media disks hold a root folder.
            The sidebar shows the pinned disks, or the media disks when none is pinned.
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
          <DisksView
            data={disks.data}
            history={history.data ?? []}
            pinning={pin.isPending}
            onPin={(d, pinned) =>
              pin.mutate({ key: d.key, pinned }, { onError: (e) => toast.error(e.message) })
            }
          />
        ) : (
          <div className="text-sm text-muted-foreground">Loading…</div>
        )}
      </div>
    </div>
  );
}
