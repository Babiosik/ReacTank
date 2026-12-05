'use client';

import { History, Undo2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { dateTime } from '@/lib/format';

export interface VersionInfo {
  id: number;
  comment: string;
  publishedAt: Date | null;
  isActive: boolean;
}

/** Published versions, newest first, with rollback (publishes a copy as a new version). */
export function HistoryPanel({ versions, busy, onRollback }: { versions: VersionInfo[]; busy: boolean; onRollback: (id: number) => void }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <History className="size-4" /> Version history
        </CardTitle>
        <CardDescription>A rollback publishes the old values as a new version, so history is never rewritten.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-20">Version</TableHead>
              <TableHead>Comment</TableHead>
              <TableHead>Published</TableHead>
              <TableHead className="w-32 text-right" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((v) => (
              <TableRow key={v.id}>
                <TableCell className="font-medium tabular-nums">v{v.id}</TableCell>
                <TableCell className="whitespace-normal">{v.comment || <span className="text-muted-foreground">—</span>}</TableCell>
                <TableCell className="text-muted-foreground">{dateTime(v.publishedAt)}</TableCell>
                <TableCell className="text-right">
                  {v.isActive ? (
                    <Badge variant="success">active</Badge>
                  ) : (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (confirm(`Publish the values of v${v.id} as a new version? Running battles switch immediately.`)) onRollback(v.id);
                      }}
                    >
                      <Undo2 /> Roll back
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
