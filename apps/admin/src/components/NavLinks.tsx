'use client';

import { BarChart3, Bot, Coins, Gauge, History, Map as MapIcon, SlidersHorizontal, UserRound, Users } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '@/lib/utils';

const LINKS = [
  { href: '/', label: 'Overview', icon: Gauge, admin: false },
  { href: '/matches', label: 'Matches', icon: History, admin: false },
  { href: '/stats', label: 'Stats', icon: BarChart3, admin: false },
  { href: '/profile', label: 'Profile', icon: UserRound, admin: false },
  { href: '/balance', label: 'Balance', icon: SlidersHorizontal, admin: true },
  { href: '/economy', label: 'Economy', icon: Coins, admin: true },
  { href: '/maps', label: 'Maps', icon: MapIcon, admin: true },
  { href: '/bots', label: 'Bots', icon: Bot, admin: true },
  { href: '/accounts', label: 'Accounts', icon: Users, admin: true },
];

/** Sidebar links; admin-only pages are hidden from players (the proxy and the actions enforce it anyway). */
export function NavLinks({ admin }: { admin: boolean }) {
  const path = usePathname();
  return (
    <nav className="grid gap-1">
      {LINKS.filter((l) => admin || !l.admin).map(({ href, label, icon: Icon }) => {
        const active = href === '/' ? path === '/' : path.startsWith(href);
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              'flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors',
              active ? 'bg-primary/15 font-medium text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
            )}
          >
            <Icon className="size-4" />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
