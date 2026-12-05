'use client';

import type { ConfigChange } from '@tanks/shared';
import { Rocket } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { describeValue } from '@/lib/fields';

/** Draft vs active diff + the publish form. */
export function ChangesPanel({
  changes,
  activeVersion,
  valid,
  busy,
  onPublish,
}: {
  changes: ConfigChange[];
  activeVersion: number;
  valid: boolean;
  busy: boolean;
  onPublish: (comment: string) => Promise<boolean>;
}) {
  const [comment, setComment] = useState('');
  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader>
          <CardTitle>Changes vs active v{activeVersion}</CardTitle>
          <CardDescription>{changes.length ? `${changes.length} field(s) differ` : 'The editor matches the active version.'}</CardDescription>
        </CardHeader>
        {changes.length > 0 && (
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Field</TableHead>
                  <TableHead className="text-right">Active</TableHead>
                  <TableHead className="text-right">Draft</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {changes.map((c) => (
                  <TableRow key={c.path}>
                    <TableCell className="font-mono text-xs">{c.path}</TableCell>
                    <TableCell className="text-right text-muted-foreground tabular-nums line-through decoration-muted-foreground/40">
                      {describeValue(c.path, c.before)}
                    </TableCell>
                    <TableCell className="text-right font-medium text-primary tabular-nums">{describeValue(c.path, c.after)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        )}
      </Card>
      <Card className="h-fit">
        <CardHeader>
          <CardTitle>Publish</CardTitle>
          <CardDescription>
            Becomes the active version. Running battles switch on their next tick; HP keeps its ratio, weapon state resets.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="grid gap-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await onPublish(comment)) setComment('');
            }}
          >
            <Textarea placeholder="What changed and why (required)" value={comment} maxLength={200} onChange={(e) => setComment(e.target.value)} />
            <Button type="submit" disabled={busy || !valid || !changes.length || !comment.trim()}>
              <Rocket /> {busy ? 'Publishing…' : 'Publish'}
            </Button>
            {!valid && <p className="text-xs text-destructive">Fix the validation errors first.</p>}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
