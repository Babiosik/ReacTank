'use client';

import type { GameConfig } from '@tanks/shared';
import { CircleAlert, CircleCheck, RotateCcw, Save } from 'lucide-react';
import { useEffect, useRef, useState, useTransition } from 'react';
import { type ActionState, discardDraftAction, publishAction, rollbackAction, saveDraftAction } from '@/app/actions';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { cn } from '@/lib/utils';
import { AnalyticsPanel } from './AnalyticsPanel';
import { ChangesPanel } from './ChangesPanel';
import { EconomyPanel } from './EconomyPanel';
import { BotsPanel, type BotsExtra } from './BotsPanel';
import { GeneralPanel, HullsPanel, WeaponsPanel } from './EntityPanels';
import { PaintsPanel } from './PaintsPanel';
import { SimulatorPanel } from './SimulatorPanel';
import { HistoryPanel, type VersionInfo } from './HistoryPanel';
import { useEditor } from './useEditor';

export type Section = 'turrets' | 'hulls' | 'paints' | 'rules' | 'economy' | 'simulator' | 'analytics' | 'bots';

const LABELS: Record<Section | 'changes' | 'history', string> = {
  turrets: 'Turrets',
  hulls: 'Hulls',
  paints: 'Paints',
  rules: 'Rules',
  economy: 'Economy',
  simulator: 'Simulator',
  analytics: 'Analytics',
  bots: 'Bot skill',
  changes: 'Changes & publish',
  history: 'History',
};

export interface WorkspaceProps {
  sections: Section[];
  active: { id: number; config: GameConfig };
  draft: GameConfig | null;
  history: VersionInfo[];
  /** Bots section: published maps for the benchmark, game URL for the dev test drive. */
  bots?: BotsExtra;
}

/**
 * The balance editor: one working copy of the whole GameConfig (the draft if
 * there is one, else the active version), validated live with the shared Zod
 * schema. Save keeps it as the single draft; publish makes it active and
 * the game server applies it on its next tick.
 */
export function Workspace({ sections, active, draft, history, bots }: WorkspaceProps) {
  const ed = useEditor(active.config, draft ?? active.config);
  const [hasDraft, setHasDraft] = useState(draft !== null);
  const [notice, setNotice] = useState<ActionState | null>(null);
  const [busy, start] = useTransition();
  const [tab, setTab] = useState<string>(sections[0]!);

  // A publish / rollback (here or in another tab) changes the active version:
  // restart the editor from it, keeping the tab and the result notice.
  const shownVersion = useRef(active.id);
  useEffect(() => {
    if (shownVersion.current === active.id) return;
    shownVersion.current = active.id;
    ed.reset(draft ?? active.config);
    setHasDraft(draft !== null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active.id]);

  const run = (fn: () => Promise<ActionState>, after?: (r: ActionState) => void) =>
    new Promise<boolean>((resolve) =>
      start(async () => {
        const r = await fn();
        setNotice(r);
        if (r.ok) after?.(r);
        resolve(r.ok);
      }),
    );

  const save = () =>
    run(
      () => saveDraftAction(ed.config),
      () => {
        ed.markSaved();
        setHasDraft(true);
      },
    );
  const discard = () => {
    if (!confirm('Throw away the draft and all unsaved edits?')) return;
    void run(discardDraftAction, () => {
      ed.reset(active.config);
      setHasDraft(false);
    });
  };

  return (
    <div className="grid gap-4">
      <div className="sticky top-0 z-10 -mx-2 flex flex-wrap items-center gap-3 rounded-lg border bg-background/90 px-3 py-2 backdrop-blur">
        <Badge variant="secondary">active v{active.id}</Badge>
        {hasDraft ? <Badge variant="default">draft</Badge> : <Badge variant="outline">no draft</Badge>}
        {ed.dirty && <Badge variant="warning">unsaved edits</Badge>}
        <span className="text-sm text-muted-foreground">
          {ed.changes.length} change{ed.changes.length === 1 ? '' : 's'} vs active
        </span>
        {!ed.valid && (
          <span className="flex items-center gap-1 text-sm text-destructive">
            <CircleAlert className="size-4" /> {ed.errors.size} invalid field{ed.errors.size === 1 ? '' : 's'}
          </span>
        )}
        <div className="ml-auto flex gap-2">
          <Button variant="ghost" size="sm" disabled={busy || (!hasDraft && !ed.dirty)} onClick={discard}>
            <RotateCcw /> Discard
          </Button>
          <Button variant="outline" size="sm" disabled={busy || !ed.dirty || !ed.valid} onClick={() => void save()}>
            <Save /> Save draft
          </Button>
          <Button size="sm" disabled={busy || !ed.changes.length} onClick={() => setTab('changes')}>
            Review & publish
          </Button>
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={cn('rounded-lg border px-4 py-3 text-sm', notice.ok ? 'border-success/30 bg-success/10' : 'border-destructive/30 bg-destructive/10')}
        >
          <div className="flex items-center gap-2 font-medium">
            {notice.ok ? <CircleCheck className="size-4 text-success" /> : <CircleAlert className="size-4 text-destructive" />}
            {notice.message}
          </div>
          {notice.errors && (
            <ul className="mt-1 list-inside list-disc text-xs text-muted-foreground">
              {notice.errors.slice(0, 6).map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {notice.server && <div className={cn('mt-1 text-xs', notice.server.ok ? 'text-muted-foreground' : 'text-warning')}>{notice.server.message}</div>}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          {[...sections, 'changes' as const, 'history' as const].map((s) => (
            <TabsTrigger key={s} value={s}>
              {LABELS[s]}
              {s === 'changes' && ed.changes.length > 0 && <Badge className="h-4 px-1.5 text-[10px]">{ed.changes.length}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
        {sections.includes('turrets') && (
          <TabsContent value="turrets">
            <WeaponsPanel ed={ed} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('hulls') && (
          <TabsContent value="hulls">
            <HullsPanel ed={ed} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('paints') && (
          <TabsContent value="paints">
            <PaintsPanel ed={ed} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('rules') && (
          <TabsContent value="rules">
            <GeneralPanel ed={ed} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('economy') && (
          <TabsContent value="economy">
            <EconomyPanel ed={ed} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('simulator') && (
          <TabsContent value="simulator">
            <SimulatorPanel config={ed.config} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('analytics') && (
          <TabsContent value="analytics">
            <AnalyticsPanel config={ed.config} active={active.config} />
          </TabsContent>
        )}
        {sections.includes('bots') && (
          <TabsContent value="bots">
            <BotsPanel ed={ed} active={active.config} extra={bots} />
          </TabsContent>
        )}
        <TabsContent value="changes">
          <ChangesPanel
            changes={ed.changes}
            activeVersion={active.id}
            valid={ed.valid}
            busy={busy}
            onPublish={(comment) => run(() => publishAction(ed.config, comment))}
          />
        </TabsContent>
        <TabsContent value="history">
          <HistoryPanel versions={history} busy={busy} onRollback={(id) => void run(() => rollbackAction(id))} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
