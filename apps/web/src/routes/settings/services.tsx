import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { CheckCircle2, Loader2, Plus, XCircle } from 'lucide-react';
import {
  serviceTypeLabels,
  serviceTypes,
  singleInstanceServiceTypes,
  type ServiceDto,
  type ServiceTestResult,
  type ServiceType,
} from '@evictarr/shared';
import { PageHeader } from '@/components/page';
import { ServiceDialog } from '@/components/service-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useServices, useTestService } from '@/hooks/services';

export const Route = createFileRoute('/settings/services')({ component: ServicesPage });

const descriptions: Record<ServiceType, string> = {
  sonarr: 'Series, sizes and tags. Add one per instance (e.g. Sonarr and Sonarr Anime).',
  radarr: 'Movies, sizes and tags. Add one per instance (e.g. Radarr and Radarr 4K).',
  tautulli: 'Watch history: last played and play counts.',
  plex: 'Libraries, posters and the link between Tautulli and Sonarr/Radarr.',
  seerr: 'Requests: who asked for each title and when (Overseerr, Jellyseerr or Seerr).',
};

type DialogState = { type: ServiceType; service?: ServiceDto } | null;

function ServicesPage() {
  const { data: services = [], isLoading, error } = useServices();
  const [dialog, setDialog] = useState<DialogState>(null);

  return (
    <div className="pb-8">
      <PageHeader
        title="Services"
        description="Connect Evictarr to your media stack. Keys are stored in the Evictarr database in /config."
      />
      {error && <p className="px-6 text-destructive">{error.message}</p>}
      <div className="grid gap-6 px-6">
        {serviceTypes.map((type) => {
          const ofType = services.filter((s) => s.type === type);
          const canAdd = !singleInstanceServiceTypes.includes(type) || ofType.length === 0;
          return (
            <section key={type}>
              <div className="mb-2 flex items-end justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold">{serviceTypeLabels[type]}</h2>
                  <p className="text-sm text-muted-foreground">{descriptions[type]}</p>
                </div>
              </div>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {ofType.map((s) => (
                  <ServiceCard
                    key={s.id}
                    service={s}
                    onEdit={() => setDialog({ type, service: s })}
                  />
                ))}
                {canAdd && !isLoading && (
                  <button
                    type="button"
                    onClick={() => setDialog({ type })}
                    className="flex min-h-24 items-center justify-center gap-2 rounded-lg border border-dashed text-muted-foreground hover:border-primary hover:text-primary"
                  >
                    <Plus className="size-4" /> Add {serviceTypeLabels[type]}
                  </button>
                )}
              </div>
            </section>
          );
        })}
      </div>
      {dialog && (
        <ServiceDialog
          key={`${dialog.type}-${dialog.service?.id ?? 'new'}`}
          type={dialog.type}
          service={dialog.service}
          open
          onOpenChange={(open) => !open && setDialog(null)}
        />
      )}
    </div>
  );
}

function ServiceCard({ service, onEdit }: { service: ServiceDto; onEdit: () => void }) {
  const test = useTestService();
  const [result, setResult] = useState<ServiceTestResult | null>(null);
  return (
    <Card className="flex flex-col gap-3 p-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="truncate font-medium">{service.name}</div>
          <div className="truncate text-xs text-muted-foreground">{service.url}</div>
        </div>
        {!service.enabled && <Badge variant="outline">Disabled</Badge>}
      </div>
      {result && (
        <div
          role="status"
          className={`flex items-center gap-1.5 text-xs ${result.ok ? 'text-success' : 'text-destructive'}`}
        >
          {result.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}
          <span className="truncate" title={result.message}>
            {result.message}
          </span>
        </div>
      )}
      <div className="mt-auto flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={test.isPending}
          onClick={() =>
            test.mutate(
              { id: service.id },
              {
                onSuccess: setResult,
                onError: (e) => setResult({ ok: false, message: e.message }),
              },
            )
          }
        >
          {test.isPending && <Loader2 className="animate-spin" />}
          Test
        </Button>
        <Button size="sm" variant="secondary" onClick={onEdit}>
          Edit
        </Button>
      </div>
    </Card>
  );
}
