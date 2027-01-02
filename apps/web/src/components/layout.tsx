import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Gauge,
  Library,
  ListChecks,
  Server,
  Settings,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import type { Settings as SettingsDto } from '@evictarr/shared';
import { api } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Toaster } from 'sonner';
import { DiskWidget } from './disk-widget';

interface NavItem {
  to?: string;
  label: string;
  icon: ReactNode;
  disabledHint?: string;
  children?: { to: string; label: string }[];
}

const nav: NavItem[] = [
  { to: '/', label: 'Overview', icon: <Gauge /> },
  { to: '/library', label: 'Library', icon: <Library /> },
  { to: '/lists', label: 'Lists', icon: <ListChecks /> },
  { to: '/activity', label: 'Activity', icon: <Activity /> },
  {
    label: 'Settings',
    icon: <Settings />,
    children: [
      { to: '/settings/services', label: 'Services' },
      { to: '/settings/general', label: 'General' },
      { to: '/settings/notifications', label: 'Notifications' },
    ],
  },
  {
    label: 'System',
    icon: <Server />,
    children: [
      { to: '/system/tasks', label: 'Tasks' },
      { to: '/system/disks', label: 'Disks' },
    ],
  },
];

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col overflow-y-auto bg-sidebar">
        <div className="flex h-14 items-center gap-2 px-4 text-lg font-semibold tracking-tight">
          <img src="/favicon.svg" alt="" className="size-7" />
          Evictarr
        </div>
        <nav className="flex flex-col gap-0.5 px-2 py-2 text-sm">
          {nav.map((item) => (
            <NavEntry key={item.label} item={item} />
          ))}
        </nav>
        <div className="mt-auto">
          <DiskWidget />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-end gap-3 border-b px-6">
          <DryRunBadge />
        </header>
        <main className="min-h-0 flex-1 overflow-auto">{children}</main>
      </div>
      <Toaster theme="dark" position="bottom-right" richColors />
    </div>
  );
}

const linkClass =
  'flex items-center gap-3 rounded-md px-3 py-2 text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-4';
const activeClass = 'bg-accent text-foreground';

function NavEntry({ item }: { item: NavItem }) {
  if (item.to) {
    return (
      <Link
        to={item.to}
        className={linkClass}
        activeProps={{ className: activeClass }}
        activeOptions={{ exact: item.to === '/' }}
      >
        {item.icon}
        {item.label}
      </Link>
    );
  }
  if (item.children) {
    return (
      <div className="mt-2">
        <div className="flex items-center gap-3 px-3 py-2 text-muted-foreground [&_svg]:size-4">
          {item.icon}
          {item.label}
        </div>
        <div className="ml-7 flex flex-col gap-0.5">
          {item.children.map((c) => (
            <Link
              key={c.to}
              to={c.to}
              className="rounded-md px-3 py-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
              activeProps={{ className: activeClass }}
            >
              {c.label}
            </Link>
          ))}
        </div>
      </div>
    );
  }
  return (
    <span className={`${linkClass} cursor-not-allowed opacity-50`} title={item.disabledHint}>
      {item.icon}
      {item.label}
    </span>
  );
}

function DryRunBadge() {
  const { data } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<SettingsDto>('/settings'),
  });
  // Treat unknown as dry run: it is the default and the safe assumption.
  const dryRun = data?.['deletion.dryRun'] ?? true;
  return dryRun ? (
    <Badge variant="success" title="Nothing will be deleted while dry run is on">
      <ShieldCheck /> Dry run on
    </Badge>
  ) : (
    <Badge variant="destructive">
      <Timer /> Deletions live
    </Badge>
  );
}
