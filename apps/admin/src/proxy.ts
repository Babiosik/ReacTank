import { NextResponse } from 'next/server';
import { auth } from '@/auth';
import { canAccess, HOME } from '@/lib/access';

/**
 * Pages need an Auth.js session; without one the request goes to /login.
 * Admin-only pages (lib/access.ts) send a player home. Exceptions (see
 * `matcher`): the login page, Auth.js routes, Next assets and the machine
 * APIs the game server calls with its Bearer token (/api/config/active, /api/maps/active,
 * /api/matches, /api/game/*), which check their own credentials.
 */
export const proxy = auth((request) => {
  const user = request.auth?.user;
  const { pathname } = request.nextUrl;
  if (!user?.id) {
    const url = request.nextUrl.clone();
    url.pathname = '/login';
    url.search = pathname === '/' ? '' : `?next=${encodeURIComponent(pathname)}`;
    return NextResponse.redirect(url);
  }
  if (!canAccess(pathname, user.role)) {
    const url = request.nextUrl.clone();
    url.pathname = HOME;
    url.search = '';
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
});

export const config = {
  matcher: ['/((?!login|api/auth|api/config/active|api/maps/active|api/matches|api/game|_next/static|_next/image|favicon\\.ico|icon\\.svg).*)'],
};
