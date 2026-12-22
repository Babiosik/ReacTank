'use server';

import { AuthError } from 'next-auth';
import { revalidatePath } from 'next/cache';
import { signIn, signOut } from '@/auth';
import { getDb } from '@/db/client';
import { requireAdmin, requireUser } from '@/lib/authz';
import { grantCrystals, resetProgress } from '@/lib/economy';
import { notifyMapsReload, notifyReload } from '@/lib/game-server';
import { archiveMap, createMap, discardMapDraft, importMap, publishMapDraft, rollbackMap, saveMapDraft } from '@/lib/maps';
import { createUser, setPassword, updateProfile } from '@/lib/users';
import { discardDraft, publishDraft, rollbackTo, saveDraft, type Result } from '@/lib/versions';

/** What every balance action returns to the UI. */
export interface ActionState {
  ok: boolean;
  message: string;
  errors?: string[];
  /** Game server outcome after a publish / rollback (the DB change stands either way). */
  server?: { ok: boolean; message: string };
}

function refresh(): void {
  revalidatePath('/', 'layout');
}

async function announce(): Promise<ActionState['server']> {
  const r = await notifyReload();
  return r.ok
    ? { ok: true, message: `Game server applied v${r.value.version} in ${r.value.battles} battle(s)` }
    : { ok: false, message: `${r.error}. It loads the active version on its next start.` };
}

function fail<T>(r: Extract<Result<T>, { ok: false }>): ActionState {
  return { ok: false, message: r.error, errors: r.errors };
}

export async function saveDraftAction(config: unknown): Promise<ActionState> {
  await requireAdmin();
  const r = await saveDraft(await getDb(), config);
  refresh();
  return r.ok ? { ok: true, message: 'Draft saved' } : fail(r);
}

export async function discardDraftAction(): Promise<ActionState> {
  await requireAdmin();
  await discardDraft(await getDb());
  refresh();
  return { ok: true, message: 'Draft discarded' };
}

/** Saves the editor state as the draft, publishes it and tells the game server. */
export async function publishAction(config: unknown, comment: string): Promise<ActionState> {
  await requireAdmin();
  const db = await getDb();
  const saved = await saveDraft(db, config);
  if (!saved.ok) return fail(saved);
  const r = await publishDraft(db, comment);
  refresh();
  if (!r.ok) return fail(r);
  return { ok: true, message: `Published v${r.value.id}`, server: await announce() };
}

export async function rollbackAction(id: number): Promise<ActionState> {
  await requireAdmin();
  const r = await rollbackTo(await getDb(), id);
  refresh();
  if (!r.ok) return fail(r);
  return { ok: true, message: `Rolled back: v${r.value.id} = v${id}`, server: await announce() };
}

/** Login form: Auth.js credentials sign-in, then a redirect to `next` (same-origin paths only). */
export async function loginAction(_prev: { error: string } | null, form: FormData): Promise<{ error: string }> {
  const next = String(form.get('next') ?? '/');
  try {
    await signIn('credentials', {
      login: String(form.get('login') ?? ''),
      password: String(form.get('password') ?? ''),
      redirectTo: next.startsWith('/') && !next.startsWith('//') ? next : '/',
    });
  } catch (err) {
    if (err instanceof AuthError) return { error: err.type === 'CredentialsSignin' ? 'Wrong login or password' : 'Sign-in failed' };
    throw err; // the success redirect
  }
  return { error: '' };
}

export async function logoutAction(): Promise<void> {
  await signOut({ redirectTo: '/login' });
}

// ------------------------------------------------------------------ accounts

export async function createAccountAction(_prev: ActionState | null, form: FormData): Promise<ActionState> {
  await requireAdmin();
  const r = await createUser(await getDb(), {
    login: form.get('login'),
    name: form.get('name'),
    role: form.get('role'),
    password: form.get('password'),
  });
  refresh();
  return r.ok ? { ok: true, message: `Account '${r.value.login}' created` } : fail(r);
}

export async function resetPasswordAction(id: number, password: string): Promise<ActionState> {
  await requireAdmin();
  const r = await setPassword(await getDb(), id, password);
  return r.ok ? { ok: true, message: 'Password changed' } : fail(r);
}

/** Admin: give (positive) or take (negative) crystals; the balance never goes below zero. Logged. */
export async function grantCrystalsAction(id: number, amount: number, note: string): Promise<ActionState> {
  const admin = await requireAdmin();
  const r = await grantCrystals(await getDb(), id, amount, note || `by ${admin.login}`);
  refresh();
  return r.ok ? { ok: true, message: `Balance: ${r.value.crystals} crystals` } : fail(r);
}

/** Admin: XP, crystals and purchases back to zero (the starter kit stays). Logged. */
export async function resetProgressAction(id: number, note: string): Promise<ActionState> {
  const admin = await requireAdmin();
  const r = await resetProgress(await getDb(), id, note || `by ${admin.login}`);
  refresh();
  return r.ok ? { ok: true, message: 'Progress reset' } : fail(r);
}

/** Own profile: display name and own password. */
export async function updateOwnProfileAction(_prev: ActionState | null, form: FormData): Promise<ActionState> {
  const me = await requireUser();
  const db = await getDb();
  const name = String(form.get('name') ?? '');
  if (name.trim()) await updateProfile(db, me.id, { name });
  const password = String(form.get('password') ?? '');
  if (password) {
    const r = await setPassword(db, me.id, password);
    if (!r.ok) return fail(r);
  }
  refresh();
  return { ok: true, message: 'Saved' };
}

// --- maps (stage 13a) ---

async function announceMaps(): Promise<ActionState['server']> {
  const r = await notifyMapsReload();
  if (!r.ok) return { ok: false, message: `${r.error}. It loads the published maps on its next start.` };
  const skipped = r.value.errors.length ? `; skipped: ${r.value.errors.join('; ')}` : '';
  return { ok: !r.value.errors.length, message: `Game server has ${r.value.maps.map((m) => `${m.id} v${m.version}`).join(', ')}${skipped}` };
}

/** Editor autosave: the map JSON becomes its draft. */
export async function saveMapDraftAction(map: unknown): Promise<ActionState> {
  await requireAdmin();
  const r = await saveMapDraft(await getDb(), map);
  return r.ok ? { ok: true, message: 'Draft saved' } : fail(r);
}

export async function createMapAction(input: { id: string; name: string; width: number; height: number; cellSize: number }): Promise<ActionState & { mapId?: string }> {
  await requireAdmin();
  const r = await createMap(await getDb(), input);
  refresh();
  return r.ok ? { ok: true, message: `Map '${r.value.mapId}' created`, mapId: r.value.mapId } : fail(r);
}

export async function importMapAction(text: string): Promise<ActionState & { mapId?: string }> {
  await requireAdmin();
  const r = await importMap(await getDb(), text);
  refresh();
  return r.ok ? { ok: true, message: `Imported as a draft of '${r.value.mapId}'`, mapId: r.value.mapId } : fail(r);
}

export async function discardMapDraftAction(mapId: string): Promise<ActionState> {
  await requireAdmin();
  await discardMapDraft(await getDb(), mapId);
  refresh();
  return { ok: true, message: 'Draft discarded' };
}

/** Saves the editor state as the draft, publishes it and tells the game server. */
export async function publishMapAction(map: unknown, comment: string): Promise<ActionState> {
  await requireAdmin();
  const db = await getDb();
  const saved = await saveMapDraft(db, map);
  if (!saved.ok) return fail(saved);
  const r = await publishMapDraft(db, saved.value.mapId, comment);
  refresh();
  if (!r.ok) return fail(r);
  return { ok: true, message: `Published ${r.value.mapId} v${r.value.id}`, server: await announceMaps() };
}

export async function rollbackMapAction(id: number): Promise<ActionState> {
  await requireAdmin();
  const r = await rollbackMap(await getDb(), id);
  refresh();
  if (!r.ok) return fail(r);
  return { ok: true, message: `Rolled back: ${r.value.mapId} v${r.value.id} = v${id}`, server: await announceMaps() };
}

export async function archiveMapAction(mapId: string): Promise<ActionState> {
  await requireAdmin();
  const r = await archiveMap(await getDb(), mapId);
  refresh();
  if (!r.ok) return fail(r);
  return { ok: true, message: `'${mapId}' is out of new battles`, server: await announceMaps() };
}
