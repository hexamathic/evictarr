import { useState } from 'react';
import { createFileRoute } from '@tanstack/react-router';
import { CheckCircle2, Loader2, Plus, XCircle } from 'lucide-react';
import { toast } from 'sonner';
import {
  NotificationEvent,
  notificationEventLabels,
  notificationTypeLabels,
  type NotificationDto,
  type NotificationTestResult,
  type NotificationType,
} from '@evictarr/shared';
import { PageHeader } from '@/components/page';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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
import {
  useDeleteNotification,
  useNotifications,
  useSaveNotification,
  useTestNotification,
} from '@/hooks/notifications';

export const Route = createFileRoute('/settings/notifications')({ component: NotificationsPage });

const help: Record<NotificationType, { placeholder: string; text: string }> = {
  discord: {
    placeholder: 'https://discord.com/api/webhooks/…',
    text: 'Discord → channel settings → Integrations → Webhooks → Copy Webhook URL.',
  },
  webhook: {
    placeholder: 'https://example.com/hooks/evictarr',
    text: 'Evictarr POSTs JSON: { event, title, summary, dryRun, items: [{ title, detail }], data, sentAt }.',
  },
};

type DialogState = { type: NotificationType; target?: NotificationDto } | null;

function NotificationsPage() {
  const { data: targets = [], isLoading, error } = useNotifications();
  const [dialog, setDialog] = useState<DialogState>(null);
  return (
    <div className="pb-8">
      <PageHeader
        title="Notifications"
        description="Get a message when items join a list or are deleted. Webhook URLs are secrets: they are stored in /config and never shown again."
        actions={
          <>
            <Button size="sm" onClick={() => setDialog({ type: 'discord' })}>
              <Plus /> Add Discord
            </Button>
            <Button size="sm" variant="secondary" onClick={() => setDialog({ type: 'webhook' })}>
              <Plus /> Add webhook
            </Button>
          </>
        }
      />
      {error && <p className="px-6 text-destructive">{error.message}</p>}
      <div className="grid gap-3 px-6 sm:grid-cols-2 xl:grid-cols-3">
        {targets.map((t) => (
          <Card key={t.id} className="grid gap-2 p-4">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-medium">{t.name}</div>
                <div className="font-mono text-xs text-muted-foreground">{t.urlMasked}</div>
              </div>
              <div className="flex gap-1">
                <Badge variant="secondary">{notificationTypeLabels[t.type]}</Badge>
                {!t.enabled && <Badge variant="outline">Disabled</Badge>}
              </div>
            </div>
            <ul className="text-xs text-muted-foreground">
              {t.events.map((e) => (
                <li key={e}>· {notificationEventLabels[e]}</li>
              ))}
            </ul>
            <div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setDialog({ type: t.type, target: t })}
              >
                Edit
              </Button>
            </div>
          </Card>
        ))}
        {!isLoading && targets.length === 0 && (
          <div className="col-span-full rounded-lg border border-dashed p-10 text-center text-muted-foreground">
            No notifications yet. Add a Discord channel or any webhook.
          </div>
        )}
      </div>
      {dialog && (
        <NotificationDialog
          key={`${dialog.type}-${dialog.target?.id ?? 'new'}`}
          type={dialog.type}
          target={dialog.target}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}

function NotificationDialog({
  type,
  target,
  onClose,
}: {
  type: NotificationType;
  target?: NotificationDto;
  onClose: () => void;
}) {
  const [name, setName] = useState(target?.name ?? notificationTypeLabels[type]);
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState<NotificationEvent[]>(
    target?.events ?? [...NotificationEvent.options],
  );
  const [enabled, setEnabled] = useState(target?.enabled ?? true);
  const [result, setResult] = useState<NotificationTestResult | null>(null);
  const save = useSaveNotification();
  const test = useTestNotification();
  const remove = useDeleteNotification();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate(
      target
        ? { id: target.id, input: { name, url, events, enabled } }
        : { input: { type, name, url, events, enabled } },
      {
        onSuccess: () => {
          toast.success(`${name} saved`);
          onClose();
        },
        onError: (err) => toast.error(err.message),
      },
    );
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {target ? `Edit ${target.name}` : `Add ${notificationTypeLabels[type]}`}
            </DialogTitle>
            <DialogDescription>{help[type].text}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="n-name">Name</Label>
            <Input id="n-name" value={name} onChange={(e) => setName(e.target.value)} required />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="n-url">Webhook URL</Label>
            <Input
              id="n-url"
              type="password"
              autoComplete="off"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={target ? `${target.urlMasked} (unchanged)` : help[type].placeholder}
              required={!target}
            />
            {target && (
              <p className="text-xs text-muted-foreground">Leave empty to keep the saved URL.</p>
            )}
          </div>
          <fieldset className="grid gap-1.5 text-sm">
            <legend className="mb-1 text-sm font-medium">Send when</legend>
            {NotificationEvent.options.map((ev) => (
              <label key={ev} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="accent-[var(--primary)]"
                  checked={events.includes(ev)}
                  onChange={(e) =>
                    setEvents((cur) =>
                      e.target.checked ? [...cur, ev] : cur.filter((x) => x !== ev),
                    )
                  }
                />
                {notificationEventLabels[ev]}
              </label>
            ))}
          </fieldset>
          <div className="flex items-center gap-3">
            <Switch id="n-enabled" checked={enabled} onCheckedChange={setEnabled} />
            <Label htmlFor="n-enabled">Enabled</Label>
          </div>
          {result && (
            <div
              role="status"
              className={`flex items-center gap-2 text-sm ${result.ok ? 'text-success' : 'text-destructive'}`}
            >
              {result.ok ? <CheckCircle2 className="size-4" /> : <XCircle className="size-4" />}
              {result.message}
            </div>
          )}
          <DialogFooter className="gap-2 sm:justify-between">
            {target ? (
              <Button
                type="button"
                variant="ghost"
                className="text-destructive"
                onClick={() => {
                  if (!confirm(`Remove ${target.name}?`)) return;
                  remove.mutate(target.id, { onSuccess: onClose });
                }}
              >
                Remove
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={test.isPending || (!url && !target)}
                onClick={() => {
                  setResult(null);
                  test.mutate(
                    { id: target?.id, type, url: url || undefined },
                    {
                      onSuccess: setResult,
                      onError: (e) => setResult({ ok: false, message: e.message }),
                    },
                  );
                }}
              >
                {test.isPending && <Loader2 className="animate-spin" />} Send test
              </Button>
              <Button type="submit" disabled={save.isPending || events.length === 0}>
                Save
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
