import { clamp, wrapAngle } from './math';
import type { TankInput } from './sim/types';

/**
 * Control schemes (stage 6c): data that maps physical keys
 * (`KeyboardEvent.code`, layout independent) to TankInput. The game's input
 * layer only tracks which codes are down (+ mouse for the `mouse` scheme) and
 * calls `sampleScheme`; nothing here touches the DOM.
 */
export const CONTROL_SCHEMES = ['tanki', 'wasd-arrows', 'arrows-zxc', 'mouse'] as const;
export type ControlSchemeId = (typeof CONTROL_SCHEMES)[number];
/** New players start here (the friend's feedback: WASD by instinct, turret on the arrows). */
export const DEFAULT_SCHEME: ControlSchemeId = 'wasd-arrows';

export interface ControlScheme {
  id: ControlSchemeId;
  name: string;
  forward: readonly string[];
  back: readonly string[];
  left: readonly string[];
  right: readonly string[];
  turretLeft: readonly string[];
  turretRight: readonly string[];
  center: readonly string[];
  fire: readonly string[];
  /** Turret follows the mouse (absolute aim angle), left button fires. */
  mouse: boolean;
  /** Hint lines: [keys, action]. */
  help: readonly (readonly [string, string])[];
}

const WASD = { forward: ['KeyW'], back: ['KeyS'], left: ['KeyA'], right: ['KeyD'] } as const;
const ARROWS = { forward: ['ArrowUp'], back: ['ArrowDown'], left: ['ArrowLeft'], right: ['ArrowRight'] } as const;

export const SCHEMES: Record<ControlSchemeId, ControlScheme> = {
  tanki: {
    id: 'tanki',
    name: 'WASD + < > ? (класика Tanki)',
    ...WASD,
    turretLeft: ['Comma'],
    turretRight: ['Period'],
    center: ['Slash'],
    fire: ['Space'],
    mouse: false,
    help: [['WASD', 'рух'], ['< >', 'башта'], ['?', 'центр башти'], ['Пробіл', 'постріл']],
  },
  'wasd-arrows': {
    id: 'wasd-arrows',
    name: 'WASD + стрілки (башта)',
    ...WASD,
    turretLeft: ['ArrowLeft'],
    turretRight: ['ArrowRight'],
    center: ['ArrowDown', 'ArrowUp'],
    fire: ['Space'],
    mouse: false,
    help: [['WASD', 'рух'], ['← →', 'башта'], ['↓ / ↑', 'центр башти'], ['Пробіл', 'постріл']],
  },
  'arrows-zxc': {
    id: 'arrows-zxc',
    name: 'Стрілки + Z X C',
    ...ARROWS,
    turretLeft: ['KeyZ'],
    turretRight: ['KeyX'],
    center: ['KeyC'],
    fire: ['Space'],
    mouse: false,
    help: [['Стрілки', 'рух'], ['Z X', 'башта'], ['C', 'центр башти'], ['Пробіл', 'постріл']],
  },
  mouse: {
    id: 'mouse',
    name: 'WASD + миша',
    ...WASD,
    turretLeft: [],
    turretRight: [],
    center: ['KeyC'],
    fire: ['Space'],
    mouse: true,
    help: [['WASD', 'рух'], ['Миша', 'башта (клік — захопити курсор)'], ['ЛКМ / Пробіл', 'постріл'], ['C', 'центр башти']],
  },
};

export function isControlScheme(v: unknown): v is ControlSchemeId {
  return typeof v === 'string' && (CONTROL_SCHEMES as readonly string[]).includes(v);
}

/** Every code any scheme uses (the input layer prevents their browser defaults). */
export function schemeCodes(s: ControlScheme): string[] {
  return [...s.forward, ...s.back, ...s.left, ...s.right, ...s.turretLeft, ...s.turretRight, ...s.center, ...s.fire];
}

/**
 * Keys bound outside the schemes: Space fire, F1 hint, F3 bot overlay, Tab
 * scores, Esc menu, M mute, 1..4 team quick chat, Q / E previous / next
 * respawn place in control points (Keyboard.ts, AudioEngine).
 * No scheme may use any of them (controls.test.ts).
 */
export const QUICK_CHAT_KEYS: readonly string[] = ['Digit1', 'Digit2', 'Digit3', 'Digit4'];
/** Control points respawn place while dead: previous / next (stage 16b). */
export const SPAWN_PICK_KEYS: readonly [string, string] = ['KeyQ', 'KeyE'];
export const RESERVED_KEYS: readonly string[] = ['Space', 'F1', 'F3', 'Tab', 'Escape', 'KeyM', ...QUICK_CHAT_KEYS, ...SPAWN_PICK_KEYS];

/** Phrase index of a quick chat key (Digit1 → 0), or -1 (not a chat key, or beyond the phrase count). */
export function quickChatKey(code: string, phraseCount: number): number {
  const i = QUICK_CHAT_KEYS.indexOf(code);
  return i < phraseCount ? i : -1;
}

function any(codes: readonly string[], down: (code: string) => boolean): number {
  for (const c of codes) if (down(c)) return 1;
  return 0;
}

export interface SchemeExtras {
  /** Edge: a center key went down since the last sample. */
  centerPressed: boolean;
  /** Mouse scheme: left button held (pointer captured). */
  mouseFire: boolean;
  /** Mouse scheme: turret target angle relative to the hull, or null while the mouse is not captured. */
  aimAngle: number | null;
}

/**
 * One tick of input from held keys (no allocation). In the mouse scheme the
 * turret takes the absolute aim and the center key is the caller's job (it
 * resets the aim, see MouseAim.reset).
 */
export function sampleScheme(s: ControlScheme, down: (code: string) => boolean, extras: Readonly<SchemeExtras>, out: TankInput): TankInput {
  out.throttle = any(s.forward, down) - any(s.back, down);
  out.steer = any(s.right, down) - any(s.left, down);
  out.turret = any(s.turretRight, down) - any(s.turretLeft, down);
  out.fire = any(s.fire, down) === 1 || (s.mouse && extras.mouseFire);
  out.aimTurret = s.mouse && extras.aimAngle !== null;
  out.aimAngle = out.aimTurret ? wrapAngle(extras.aimAngle!) : 0;
  out.centerTurret = !out.aimTurret && extras.centerPressed;
  return out;
}

/** Radians per pixel of mouse movement at sensitivity 1. */
export const MOUSE_RAD_PER_PX = 0.0025;
/** The aim may lead the turret by at most this much (the camera follows the turret, the cursor is hidden). */
export const MOUSE_MAX_LEAD = Math.PI / 2;

/**
 * Mouse aim: the turret's target angle relative to the hull. Pointer-locked
 * mouse movement turns it; it stays within MOUSE_MAX_LEAD of the turret's
 * real angle so a fast flick never leaves the aim somewhere off screen.
 */
export class MouseAim {
  angle = 0;

  /** Back onto a turret angle (round start, respawn; 0 = center key). */
  reset(turretAngle: number): void {
    this.angle = wrapAngle(turretAngle);
  }

  /** `dxPx` of mouse movement (right = increasing angle); `turretAngle` = the turret's hull-relative angle now. */
  move(dxPx: number, sensitivity: number, turretAngle: number): void {
    const lead = clamp(wrapAngle(this.angle - turretAngle) + dxPx * MOUSE_RAD_PER_PX * sensitivity, -MOUSE_MAX_LEAD, MOUSE_MAX_LEAD);
    this.angle = wrapAngle(turretAngle + lead);
  }
}
