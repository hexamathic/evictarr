import { createFileRoute, Link } from '@tanstack/react-router';
import type { ListDto } from '@evictarr/shared';
import { Clock, Film, Plus, Timer, Tv } from 'lucide-react';
import { PageHeader } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useLists } from '@/hooks/lists';
import { formatBytes, formatRelative } from '@/lib/format';

export const Route = createFileRoute('/lists/')({ component: ListsPage });

function ListsPage() {
  const { data: lists = [], isLoading, error } = useLists();
  return (
    <div className="pb-8">
      <PageHeader
        title="Lists"
        description="Rule-based lists of media to review, whitelist or delete."
        actions={
          <Button asChild>
            <Link to="/lists/new">
              <Plus /> New list
            </Link>
          </Button>
        }
      />
      {error && <p className="px-6 text-destructive">{error.message}</p>}
      <div className="grid gap-4 px-6 md:grid-cols-2 xl:grid-cols-3">
        {lists.map((l) => (
          <Link key={l.id} to="/lists/$listId" params={{ listId: String(l.id) }} className="group">
            <Card className="h-full p-4 transition-colors group-hover:border-primary/60">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold">
                  {l.mediaType === 'movie' ? (
                    <Film className="size-4 text-muted-foreground" />
                  ) : (
                    <Tv className="size-4 text-muted-foreground" />
                  )}
                  {l.name}
                </div>
                <div className="flex gap-1">
                  {l.actionConfig.autoDelete && l.enabled && (
                    <Badge variant="warning" title="Items are deleted automatically when due">
                      <Timer /> Auto-delete
                    </Badge>
                  )}
                  {!l.actionConfig.autoDelete && (
                    <Badge
                      variant="outline"
                      title="Items collect here for you to delete or whitelist by hand"
                    >
                      Review
                    </Badge>
                  )}
                  {!l.enabled && <Badge variant="outline">Disabled</Badge>}
                </div>
              </div>
              <div className="mt-4 flex items-baseline gap-2">
                <span className="text-3xl font-semibold">{l.stats.active.toLocaleString()}</span>
                <span className="text-sm text-muted-foreground">
                  items · {formatBytes(l.stats.activeSizeBytes)}
                </span>
              </div>
              <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
                {footer(l).map((part, i) => (
                  <span key={i} className="flex items-center gap-1">
                    {i > 0 && '· '}
                    {part}
                  </span>
                ))}
              </div>
            </Card>
          </Link>
        ))}
        {!isLoading && lists.length === 0 && (
          <div className="col-span-full rounded-lg border border-dashed p-10 text-center text-muted-foreground">
            No lists yet.{' '}
            <Link to="/lists/new" className="text-primary hover:underline">
              Create your first list
            </Link>{' '}
            from a template like "Not watched in 180 days".
          </div>
        )}
      </div>
    </div>
  );
}

/** The card footer's segments, joined with " · " so there is never a leading separator. */
function footer(l: ListDto): React.ReactNode[] {
  const parts: React.ReactNode[] = [];
  if (l.actionConfig.autoDelete && l.stats.nextDeleteAt) {
    parts.push(
      <>
        <Clock className="size-3" /> next due {formatRelative(l.stats.nextDeleteAt)}
      </>,
    );
  }
  if (l.stats.whitelisted > 0) parts.push(`${l.stats.whitelisted} whitelisted`);
  parts.push(
    l.actionConfig.autoDelete
      ? `deleted automatically after ${l.actionConfig.deleteAfterDays} days`
      : 'review list',
  );
  if (l.actionConfig.stickyItems) parts.push('sticky');
  return parts;
}
