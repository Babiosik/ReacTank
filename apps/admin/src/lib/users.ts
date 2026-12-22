import { cleanPlayerName, createDefaultConfig, emptyProgress, MAX_PLAYER_NAME, parseSettings, PLAYABLE_HULLS, type PlayerSettings } from '@tanks/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '@/db/client';
import { type Garage, type Role, ROLES, type User, users } from '@/db/schema';
import { progressOf } from '@/lib/economy';
import { hashPassword, verifyPassword } from '@/lib/password';
import type { Result } from '@/lib/versions';

/** What pages and the game see of an account (never the hash). */
export interface PublicUser {
  id: number;
  login: string;
  name: string;
  role: Role;
  garage: Garage | null;
  /** Game settings; null until the player first changes one in the game. */
  settings: PlayerSettings | null;
  /** Progression totals (purchases: economy.ts). */
  xp: number;
  crystals: number;
}

export function toPublic(u: User): PublicUser {
  return { id: u.id, login: u.login, name: u.name, role: u.role, garage: u.garage ?? null, settings: u.settings ? parseSettings(u.settings) : null, xp: u.xp, crystals: u.crystals };
}

/** The account as the game sees it (login / verify / update replies), with its progression (purchases from the DB). */
export async function gameUser(db: Db, u: Pick<PublicUser, 'id' | 'name' | 'role' | 'garage' | 'settings'>) {
  const progress = (await progressOf(db, u.id)) ?? emptyProgress();
  return { id: u.id, name: u.name, role: u.role, garage: u.garage ?? null, settings: u.settings ?? null, progress };
}

const LoginSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_.-]{3,24}$/, 'login: 3–24 chars, a–z 0–9 _ . -');
const PasswordSchema = z.string().min(6, 'password: at least 6 characters').max(128);

export const NewUserSchema = z.object({
  login: LoginSchema,
  name: z.string().trim().min(1).max(MAX_PLAYER_NAME),
  role: z.enum(ROLES),
  password: PasswordSchema,
});

/** Garage from untrusted input: known hull and turret, else null. */
export function parseGarage(input: unknown): Garage | null {
  if (!input || typeof input !== 'object') return null;
  const { hullId, weaponId, paintId } = input as Record<string, unknown>;
  if (typeof hullId !== 'string' || !(PLAYABLE_HULLS as readonly string[]).includes(hullId)) return null;
  const ref = createDefaultConfig();
  if (typeof weaponId !== 'string' || !(weaponId in ref.weapons)) return null;
  return typeof paintId === 'string' && paintId in ref.paints ? { hullId, weaponId, paintId } : { hullId, weaponId };
}

function issues(e: z.ZodError): string[] {
  return e.issues.map((i) => i.message);
}

export async function createUser(db: Db, input: unknown, now = new Date()): Promise<Result<PublicUser>> {
  const r = NewUserSchema.safeParse(input);
  if (!r.success) return { ok: false, error: 'Invalid account', errors: issues(r.error) };
  const { login, name, role, password } = r.data;
  if (await findByLogin(db, login)) return { ok: false, error: `Login '${login}' is taken` };
  const [row] = await db
    .insert(users)
    .values({ login, name: cleanPlayerName(name), role, passwordHash: await hashPassword(password), createdAt: now })
    .returning();
  return { ok: true, value: toPublic(row!) };
}

export async function findByLogin(db: Db, login: string): Promise<User | null> {
  const [u] = await db.select().from(users).where(eq(users.login, login.trim().toLowerCase())).limit(1);
  return u ?? null;
}

export async function getUser(db: Db, id: number): Promise<User | null> {
  const [u] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return u ?? null;
}

export async function listUsers(db: Db): Promise<PublicUser[]> {
  return (await db.select().from(users).orderBy(asc(users.id))).map(toPublic);
}

/** Login + password check (Auth.js authorize and the game login). */
export async function checkCredentials(db: Db, login: unknown, password: unknown): Promise<PublicUser | null> {
  if (typeof login !== 'string' || typeof password !== 'string' || password.length > 128) return null;
  const u = await findByLogin(db, login);
  if (!u) {
    await hashPassword(password); // same cost either way: no user enumeration by timing
    return null;
  }
  return (await verifyPassword(password, u.passwordHash)) ? toPublic(u) : null;
}

export async function setPassword(db: Db, id: number, password: unknown): Promise<Result<null>> {
  const r = PasswordSchema.safeParse(password);
  if (!r.success) return { ok: false, error: 'Invalid password', errors: issues(r.error) };
  await db.update(users).set({ passwordHash: await hashPassword(r.data) }).where(eq(users.id, id));
  return { ok: true, value: null };
}

/** Player-editable fields (from the game or the profile page). Unknown / invalid values are ignored. */
export async function updateProfile(db: Db, id: number, patch: { name?: unknown; garage?: unknown; settings?: unknown }): Promise<PublicUser | null> {
  const set: Partial<Pick<User, 'name' | 'garage' | 'settings'>> = {};
  // Settings are normalized field by field (bad values → defaults), never rejected as a whole.
  if (patch.settings && typeof patch.settings === 'object') set.settings = parseSettings(patch.settings);
  if (typeof patch.name === 'string' && patch.name.trim()) set.name = cleanPlayerName(patch.name);
  const garage = parseGarage(patch.garage);
  if (garage) set.garage = garage;
  if (Object.keys(set).length) await db.update(users).set(set).where(eq(users.id, id));
  const u = await getUser(db, id);
  return u ? toPublic(u) : null;
}

/**
 * First start: no accounts yet and ADMIN_PASSWORD set → the admin account
 * (login ADMIN_LOGIN, default `admin`). Afterwards accounts live only in the DB.
 */
export async function seedAdmin(db: Db, login: string, password: string, now = new Date()): Promise<void> {
  if (!password) return;
  const [{ n }] = (await db.select({ n: sql<number>`count(*)` }).from(users)) as [{ n: number }];
  if (n > 0) return;
  const r = await createUser(db, { login: login || 'admin', name: 'Admin', role: 'admin', password }, now);
  if (!r.ok) console.warn(`[admin] could not create the first admin: ${r.error} ${r.errors?.join('; ') ?? ''}`);
}
