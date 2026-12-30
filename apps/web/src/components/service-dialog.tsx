import { useState } from 'react';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import {
  serviceTypeLabels,
  type ServiceDto,
  type ServiceTestResult,
  type ServiceType,
} from '@evictarr/shared';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useDeleteService, useSaveService, useTestService } from '@/hooks/services';

const defaults: Record<ServiceType, { url: string; keyLabel: string; keyHelp: string }> = {
  sonarr: {
    url: 'http://localhost:8989',
    keyLabel: 'API key',
    keyHelp: 'Sonarr → Settings → General → Security',
  },
  radarr: {
    url: 'http://localhost:7878',
    keyLabel: 'API key',
    keyHelp: 'Radarr → Settings → General → Security',
  },
  tautulli: {
    url: 'http://localhost:8181',
    keyLabel: 'API key',
    keyHelp: 'Tautulli → Settings → Web Interface → API',
  },
  plex: {
    url: 'http://localhost:32400',
    keyLabel: 'Plex token',
    keyHelp:
      'Use the X-Plex-Token of the server owner (see the Plex support article "Finding an authentication token")',
  },
  seerr: {
    url: 'http://localhost:5055',
    keyLabel: 'API key',
    keyHelp: 'Seerr → Settings → General → API Key (Overseerr and Jellyseerr work the same way)',
  },
};

export function ServiceDialog({
  type,
  service,
  open,
  onOpenChange,
}: {
  type: ServiceType;
  service?: ServiceDto;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const d = defaults[type];
  const [name, setName] = useState(service?.name ?? serviceTypeLabels[type]);
  const [url, setUrl] = useState(service?.url ?? d.url);
  const [externalUrl, setExternalUrl] = useState(service?.externalUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [enabled, setEnabled] = useState(service?.enabled ?? true);
  const [clearAfterDelete, setClearAfterDelete] = useState(
    service?.options.clearAfterDelete ?? true,
  );
  const [result, setResult] = useState<ServiceTestResult | null>(null);

  // The stored key is only reused at the same address; a new URL needs the key again.
  const sameUrl = !!service && url.trim().replace(/\/+$/, '') === service.url;
  const keyRequired = !sameUrl;

  const save = useSaveService();
  const test = useTestService();
  const remove = useDeleteService();

  const runTest = () => {
    setResult(null);
    test.mutate(
      { id: service?.id, type, url, apiKey: apiKey || undefined },
      {
        onSuccess: setResult,
        onError: (e) => setResult({ ok: false, message: e.message }),
      },
    );
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate(
      {
        id: service?.id,
        input: {
          type,
          name,
          url,
          externalUrl: externalUrl.trim() || null,
          apiKey,
          enabled,
          ...(type === 'seerr' ? { options: { clearAfterDelete } } : {}),
        },
      },
      {
        onSuccess: () => {
          toast.success(`${name} saved`);
          onOpenChange(false);
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {service ? 'Edit' : 'Add'} {serviceTypeLabels[type]}
            </DialogTitle>
            <DialogDescription>
              {type === 'sonarr' || type === 'radarr'
                ? 'Evictarr reads your library from here and deletes through it only when you ask (never while dry run is on).'
                : type === 'seerr'
                  ? 'Evictarr reads who requested each title. It only changes Seerr when the option below is on, and only after a real delete.'
                  : 'Evictarr only reads from this service.'}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-2">
            <Label htmlFor="svc-name">Name</Label>
            <Input id="svc-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="svc-url">URL</Label>
            <Input
              id="svc-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={d.url}
              required
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="svc-external-url">External URL (optional)</Label>
            <Input
              id="svc-external-url"
              value={externalUrl}
              onChange={(e) => setExternalUrl(e.target.value)}
              placeholder={type === 'plex' ? 'https://plex.example.com' : url || d.url}
            />
            <p className="text-xs text-muted-foreground">
              Address your browser uses to open this service, if different. Used only for links.
              {type === 'plex' && ' When empty, Plex links open in Plex Web on app.plex.tv.'}
            </p>
          </div>
          <div className="grid gap-2">
            <Label htmlFor="svc-key">{d.keyLabel}</Label>
            <Input
              id="svc-key"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={sameUrl ? `${service.apiKeyMasked} (leave empty to keep)` : ''}
              required={keyRequired}
            />
            <p className="text-xs text-muted-foreground">{d.keyHelp}</p>
          </div>
          <div className="flex items-center gap-3">
            <Switch id="svc-enabled" checked={enabled} onCheckedChange={setEnabled} />
            <Label htmlFor="svc-enabled">Enabled</Label>
          </div>
          {type === 'seerr' && (
            <div className="grid gap-1">
              <div className="flex items-center gap-3">
                <Switch
                  id="svc-clear-after-delete"
                  checked={clearAfterDelete}
                  onCheckedChange={setClearAfterDelete}
                />
                <Label htmlFor="svc-clear-after-delete">Remove deleted titles from Seerr</Label>
              </div>
              <p className="text-xs text-muted-foreground">
                After a real delete (never in dry run), the title&apos;s Seerr entry and its
                requests are removed, so it can be requested again. Skipped while another copy (for
                example the 4K one) is still in the library.
              </p>
            </div>
          )}

          {result && (
            <div
              role="status"
              className={`flex items-start gap-2 rounded-md border p-3 text-sm ${result.ok ? 'border-success/40 text-success' : 'border-destructive/40 text-destructive'}`}
            >
              {result.ok ? (
                <CheckCircle2 className="mt-0.5 size-4" />
              ) : (
                <XCircle className="mt-0.5 size-4" />
              )}
              <span>{result.message}</span>
            </div>
          )}

          <DialogFooter className="sm:justify-between">
            <div>
              {service && (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive"
                  onClick={() => {
                    if (!confirm(`Remove ${service.name}? This only removes it from Evictarr.`))
                      return;
                    remove.mutate(service.id, {
                      onSuccess: () => {
                        toast.success(`${service.name} removed`);
                        onOpenChange(false);
                      },
                      onError: (err) => toast.error(err.message),
                    });
                  }}
                >
                  Remove
                </Button>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={runTest}
                disabled={test.isPending || (!apiKey && keyRequired)}
              >
                {test.isPending && <Loader2 className="animate-spin" />}
                Test
              </Button>
              <Button type="submit" disabled={save.isPending}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
