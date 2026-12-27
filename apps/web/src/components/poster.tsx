import { useState } from 'react';
import { Film, Tv } from 'lucide-react';
import type { MediaItemDto } from '@evictarr/shared';

export function Poster({ item }: { item: MediaItemDto }) {
  const [failed, setFailed] = useState(false);
  if (!item.hasPoster || failed) {
    const Icon = item.type === 'movie' ? Film : Tv;
    return (
      <div className="flex h-12 w-8 items-center justify-center rounded bg-muted text-muted-foreground">
        <Icon className="size-4" />
      </div>
    );
  }
  return (
    <img
      src={`/api/media/${item.id}/poster`}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="h-12 w-8 rounded bg-muted object-cover"
    />
  );
}
