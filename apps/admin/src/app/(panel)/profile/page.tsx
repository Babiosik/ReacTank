import type { Metadata } from 'next';
import { PageHeader } from '@/components/PageHeader';
import { PlayerProfile } from '@/components/stats/PlayerProfile';
import { Card, CardContent } from '@/components/ui/card';
import { getDb } from '@/db/client';
import { requireUser } from '@/lib/authz';
import { ProfileForm } from './ProfileForm';

export const metadata: Metadata = { title: 'Profile' };
export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const me = await requireUser();
  return (
    <>
      <PageHeader title={me.name} description="Your account. The game uses this name and garage when you sign in from the lobby." />
      <Card className="mb-4 py-4">
        <CardContent className="px-4">
          <ProfileForm name={me.name} />
        </CardContent>
      </Card>
      <PlayerProfile db={await getDb()} user={me} />
    </>
  );
}
