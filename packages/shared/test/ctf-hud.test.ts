import { describe, expect, it } from 'vitest';
import { createFlagSystem, ctfCallout, ctfFeedRow, ctfSound, EventType, FLAG_FROM_BASE, FLAG_VOID, FlagPhase, flagStatuses, flagStatusText, SFX } from '../src';

const ev = (type: number, tankId: number, value: number) => ({ type: type as never, tankId, value });

describe('ctf hud (hud/ctf.ts)', () => {
  it('kill feed rows: stole, captured, returned; auto / void returns are system rows; drops have none', () => {
    expect(ctfFeedRow(ev(EventType.FlagTake, 3, 1 | FLAG_FROM_BASE))).toEqual({ tankId: 3, text: 'вкрав червоний прапор' });
    expect(ctfFeedRow(ev(EventType.FlagTake, 3, 0))!.text).toBe('підхопив синій прапор');
    expect(ctfFeedRow(ev(EventType.FlagCapture, 4, 0))).toEqual({ tankId: 4, text: 'захопив синій прапор' });
    expect(ctfFeedRow(ev(EventType.FlagReturn, 5, 1))).toEqual({ tankId: 5, text: 'повернув червоний прапор' });
    expect(ctfFeedRow(ev(EventType.FlagReturn, -1, 0))!.tankId).toBe(-1);
    expect(ctfFeedRow(ev(EventType.FlagReturn, -1, 0 | FLAG_VOID))!.text).toContain('прірву');
    expect(ctfFeedRow(ev(EventType.FlagDrop, 3, 1))).toBeNull();
  });

  it('callouts and sounds depend on whose flag it is', () => {
    expect(ctfCallout(ev(EventType.FlagTake, 9, 0 | FLAG_FROM_BASE), 0, 1)).toBe('Наш прапор вкрадено!');
    expect(ctfCallout(ev(EventType.FlagTake, 1, 1 | FLAG_FROM_BASE), 0, 1)).toContain('везіть');
    expect(ctfCallout(ev(EventType.FlagCapture, 2, 1), 0, 1)).toBe('Прапор захоплено!');
    expect(ctfSound(ev(EventType.FlagTake, 9, 0), 0)).toBe(SFX.flagAlarm);
    expect(ctfSound(ev(EventType.FlagTake, 9, 1), 0)).toBe(SFX.flagTake);
    expect(ctfSound(ev(EventType.FlagCapture, 9, 1), 0)).toBe(SFX.flagCapture);
  });

  it('flag status line', () => {
    const fs = createFlagSystem();
    expect(flagStatuses(fs)).toEqual([]);
    fs.on = true;
    fs.flags[0].phase = FlagPhase.Base;
    fs.flags[1].phase = FlagPhase.Dropped;
    fs.flags[1].returnMs = 22_100;
    const st = flagStatuses(fs);
    expect(flagStatusText(st[0]!, () => '')).toBe('на базі');
    expect(flagStatusText(st[1]!, () => '')).toBe('лежить · 23 с');
    fs.flags[1].phase = FlagPhase.Carried;
    fs.flags[1].carrierId = 7;
    expect(flagStatusText(flagStatuses(fs)[1]!, (id) => `Танк ${id}`)).toBe('везе Танк 7');
  });
});
