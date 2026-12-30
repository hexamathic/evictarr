import { ExternalLink } from 'lucide-react';
import type { MediaLink } from '@evictarr/shared';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

/** "Open in…" menu: the item's pages in Sonarr/Radarr, Plex and Tautulli. Nothing without links. */
export function MediaLinks({ title, links }: { title: string; links: MediaLink[] }) {
  if (links.length === 0) return null;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="size-8 text-muted-foreground"
          aria-label={`Open ${title} in…`}
          title="Open in…"
        >
          <ExternalLink />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Open in…</DropdownMenuLabel>
        {links.map((l) => (
          <DropdownMenuItem key={l.url} asChild>
            <a href={l.url} target="_blank" rel="noreferrer">
              <ExternalLink />
              {l.label}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
