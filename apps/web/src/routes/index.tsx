import { createFileRoute, Link } from '@tanstack/react-router';
import { PageHeader } from '@/components/page';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export const Route = createFileRoute('/')({ component: Overview });

function Overview() {
  return (
    <div>
      <PageHeader title="Overview" />
      <div className="grid gap-4 px-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Getting started</CardTitle>
            <CardDescription>
              Add Sonarr, Radarr, Tautulli and Plex under{' '}
              <Link to="/settings/services" className="text-primary hover:underline">
                Settings → Services
              </Link>
              , then run a sync to browse your{' '}
              <Link to="/library" className="text-primary hover:underline">
                Library
              </Link>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="text-sm text-muted-foreground">
            Then create a{' '}
            <Link to="/lists/new" className="text-primary hover:underline">
              list
            </Link>{' '}
            to find media to remove. Dry run is on by default, so nothing is deleted until you turn
            it off in Settings → General.
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
