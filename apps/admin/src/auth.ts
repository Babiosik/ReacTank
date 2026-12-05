import NextAuth, { type DefaultSession } from 'next-auth';
import Credentials from 'next-auth/providers/credentials';
import { getDb } from '@/db/client';
import type { Role } from '@/db/schema';
import { env } from '@/lib/env';
import { checkCredentials } from '@/lib/users';

declare module 'next-auth' {
  interface Session {
    user: { id: string; role: Role; login: string } & DefaultSession['user'];
  }
  interface User {
    role?: Role;
    login?: string;
  }
}

/** Our claims in the Auth.js JWT. */
interface Claims {
  uid?: number;
  role?: Role;
  login?: string;
}

/**
 * Auth.js: login + password accounts (users table), JWT sessions in an
 * httpOnly cookie. The JWT carries id and role for the proxy; server
 * actions re-read the account from the DB (lib/authz.ts), so a role change
 * or a deleted account takes effect immediately where it matters.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  secret: env.authSecret || undefined,
  trustHost: true,
  session: { strategy: 'jwt', maxAge: 30 * 24 * 60 * 60 },
  pages: { signIn: '/login' },
  providers: [
    Credentials({
      credentials: { login: { label: 'Login' }, password: { label: 'Password', type: 'password' } },
      async authorize(credentials) {
        const u = await checkCredentials(await getDb(), credentials?.login, credentials?.password);
        return u ? { id: String(u.id), name: u.name, role: u.role, login: u.login } : null;
      },
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) Object.assign(token, { uid: Number(user.id), role: user.role, login: user.login } satisfies Claims);
      return token;
    },
    session({ session, token }) {
      const c = token as Claims;
      session.user.id = String(c.uid ?? '');
      session.user.role = c.role ?? 'player';
      session.user.login = c.login ?? '';
      return session;
    },
  },
});
