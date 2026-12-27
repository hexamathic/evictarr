import { AlertTriangle, CircleHelp, HardDrive } from 'lucide-react';
import type { MatchStatus } from '@evictarr/shared';
import { Badge } from '@/components/ui/badge';

export const matchStatusInfo: Record<MatchStatus, { label: string; help: string }> = {
  matched: { label: 'Matched', help: 'Linked to a Sonarr/Radarr item' },
  unmatched: {
    label: 'Not in Sonarr/Radarr',
    help: 'No Sonarr/Radarr item has this tmdb/tvdb/imdb id, so Evictarr cannot delete it',
  },
  ambiguous: {
    label: 'Ambiguous',
    help: 'Several Sonarr/Radarr instances have this title and the paths did not tell them apart',
  },
  arr_only: { label: 'Not in Plex', help: 'In Sonarr/Radarr with files, but not found in Plex' },
};

export function MatchBadge({ status }: { status: MatchStatus }) {
  const info = matchStatusInfo[status];
  switch (status) {
    case 'matched':
      return null;
    case 'unmatched':
      return (
        <Badge variant="warning" title={info.help}>
          <AlertTriangle /> {info.label}
        </Badge>
      );
    case 'ambiguous':
      return (
        <Badge variant="warning" title={info.help}>
          <CircleHelp /> {info.label}
        </Badge>
      );
    case 'arr_only':
      return (
        <Badge variant="info" title={info.help}>
          <HardDrive /> {info.label}
        </Badge>
      );
  }
}
