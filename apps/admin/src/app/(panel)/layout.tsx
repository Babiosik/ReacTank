import { LogOut } from 'lucide-react';
import type { ReactNode } from 'react';
import { logoutAction } from '@/app/actions';
import { Button } from '@/components/ui/button';
import { NavLinks } from '@/components/NavLinks';
import { requireUser } from '@/lib/authz';

/** The signed-in shell: sidebar navigation + page content. */
export default async function PanelLayout({ children }: { children: ReactNode }) {
  const me = await requireUser();
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 flex h-screen w-56 shrink-0 flex-col border-r bg-card/40 p-4">
        <div className="mb-6 flex items-center gap-2 px-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src="/icon.svg" alt="" className="size-7" />
          <div className="leading-tight">
            <div className="font-semibold">Tanks Admin</div>
            <div className="text-xs text-muted-foreground">stage 5b</div>
          </div>
        </div>
        <NavLinks admin={me.role === 'admin'} />
        <div className="mt-auto mb-2 px-2.5 text-xs text-muted-foreground">
          <div className="font-medium text-foreground">{me.name}</div>
          {me.login} · {me.role}
        </div>
        <form action={logoutAction}>
          <Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground">
            <LogOut /> Sign out
          </Button>
        </form>
      </aside>
      <main className="min-w-0 flex-1 p-6 lg:p-8">{children}</main>
    </div>
  );
}
