import {
  CONTROL_SCHEMES,
  createInput,
  DEFAULT_SCHEME,
  MouseAim,
  QUICK_CHAT_KEYS,
  SPAWN_PICK_KEYS,
  quickChatKey,
  sampleScheme,
  schemeCodes,
  SCHEMES,
  type ControlScheme,
  type SchemeExtras,
  type TankInput,
} from '@tanks/shared';

/**
 * Input layer: the active control scheme (S/controls.ts) turns held keys,
 * and in the mouse scheme the pointer-locked mouse, into one TankInput per
 * tick. Keys are KeyboardEvent.code (physical keys), so every scheme works on
 * any layout, including Ukrainian.
 *
 *  Always:  Space fire · 1..4 team quick chat phrase · Tab scores (hold)
 *           Q / E previous / next respawn place (control points, while dead)
 *           Esc menu (also frees the mouse) · F1 controls hint · F3 bot overlay
 *  Hull / turret change only in the garage (Esc → Garage).
 */
const ALWAYS = ['Space', 'F1', 'F3', 'Tab', ...QUICK_CHAT_KEYS, ...SPAWN_PICK_KEYS];
const HANDLED = new Set([...CONTROL_SCHEMES.flatMap((id) => schemeCodes(SCHEMES[id])), ...ALWAYS]);
/** A browser Esc that just released the pointer lock may also arrive as a keydown: ignore it. */
const UNLOCK_ESC_MS = 300;
/** Clicks on these never capture the mouse (menus, buttons, garage). */
const INTERACTIVE = 'button, select, input, label, a, .hud-overlay, .hud-garage-host, .settings-host, .hud-spawn';

/** What sample() needs of the own tank for mouse aim. */
interface AimRef {
  turretAngle: number;
}

export class Keyboard {
  private readonly down = new Set<string>();
  private scheme: ControlScheme = SCHEMES[DEFAULT_SCHEME];
  private sensitivity = 1;
  private debugPressed = false;
  private helpPressed = false;
  private escPressed = false;
  private readonly onDown: (e: KeyboardEvent) => void;
  private readonly onUp: (e: KeyboardEvent) => void;
  private readonly onBlur: () => void;
  private readonly onMouseDown: (e: MouseEvent) => void;
  private readonly onMouseUp: (e: MouseEvent) => void;
  private readonly onMouseMove: (e: MouseEvent) => void;
  private readonly onLockChange: () => void;
  private readonly input = createInput();
  private readonly extras: SchemeExtras = { centerPressed: false, mouseFire: false, aimAngle: null };
  private readonly aim = new MouseAim();
  private pendingDx = 0;
  private chatPick = -1;
  private spawnStep = 0;
  private phraseCount = 0;
  private locked = false;
  private unlockAt = -1e9;
  /** The session allows capturing the mouse (no menu / garage / results). */
  captureAllowed = true;
  /** The pointer lock was lost without us asking (browser Esc): the session opens the menu. */
  onUnlocked: () => void = () => {};

  constructor(
    private readonly canvas: HTMLElement,
    private readonly target: Window = window,
  ) {
    this.onDown = (e) => {
      if (e.code === 'Escape' && !e.repeat && performance.now() - this.unlockAt > UNLOCK_ESC_MS) this.escPressed = true;
      if (isTyping(e.target)) return;
      if (HANDLED.has(e.code)) e.preventDefault();
      if (e.repeat) return;
      this.down.add(e.code);
      if (this.scheme.center.includes(e.code)) this.extras.centerPressed = true;
      const phrase = quickChatKey(e.code, this.phraseCount);
      if (phrase >= 0) this.chatPick = phrase;
      if (e.code === 'F3') this.debugPressed = true;
      if (e.code === SPAWN_PICK_KEYS[0]) this.spawnStep = -1;
      if (e.code === SPAWN_PICK_KEYS[1]) this.spawnStep = 1;
      if (e.code === 'F1') this.helpPressed = true;
    };
    this.onUp = (e) => this.down.delete(e.code);
    this.onBlur = () => this.release();
    this.onMouseDown = (e) => {
      if (!this.scheme.mouse || e.button !== 0) return;
      if (this.locked) {
        this.extras.mouseFire = true;
        return;
      }
      const t = e.target as Element | null;
      if (!this.captureAllowed || !t || (t !== canvas && (!t.closest('.hud') || t.closest(INTERACTIVE)))) return;
      this.capture();
    };
    this.onMouseUp = (e) => {
      if (e.button === 0) this.extras.mouseFire = false;
    };
    this.onMouseMove = (e) => {
      if (this.locked) this.pendingDx += e.movementX;
    };
    this.onLockChange = () => {
      const was = this.locked;
      this.locked = document.pointerLockElement === canvas;
      if (was && !this.locked) {
        this.unlockAt = performance.now();
        this.extras.mouseFire = false;
        this.pendingDx = 0;
        if (this.captureAllowed) this.onUnlocked();
      }
    };
    target.addEventListener('keydown', this.onDown);
    target.addEventListener('keyup', this.onUp);
    target.addEventListener('blur', this.onBlur);
    target.addEventListener('mousedown', this.onMouseDown);
    target.addEventListener('mouseup', this.onMouseUp);
    target.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('pointerlockchange', this.onLockChange);
  }

  dispose(): void {
    this.uncapture();
    this.target.removeEventListener('keydown', this.onDown);
    this.target.removeEventListener('keyup', this.onUp);
    this.target.removeEventListener('blur', this.onBlur);
    this.target.removeEventListener('mousedown', this.onMouseDown);
    this.target.removeEventListener('mouseup', this.onMouseUp);
    this.target.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('pointerlockchange', this.onLockChange);
  }

  get activeScheme(): ControlScheme {
    return this.scheme;
  }

  /** Mouse captured (mouse scheme). */
  get mouseCaptured(): boolean {
    return this.locked;
  }

  setScheme(scheme: ControlScheme, sensitivity: number): void {
    this.sensitivity = sensitivity;
    if (scheme === this.scheme) return;
    this.scheme = scheme;
    this.release();
    if (!scheme.mouse) this.uncapture();
  }

  /** Locks the pointer (needs a user gesture: a click on the battle, the menu's Resume button). */
  capture(): void {
    if (!this.scheme.mouse || this.locked || !this.captureAllowed) return;
    try {
      const p = this.canvas.requestPointerLock() as unknown;
      if (p instanceof Promise) p.catch(() => {}); // too soon after an Esc: the next click retries
    } catch {
      /* pointer lock unsupported */
    }
  }

  /** Frees the mouse on purpose (menu, garage, results): no menu pop-up. */
  uncapture(): void {
    if (!this.locked) return;
    this.locked = false;
    this.unlockAt = performance.now();
    this.extras.mouseFire = false;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  /** Puts the mouse aim on a turret angle (round start, respawn). */
  resetAim(turretAngle: number): void {
    this.aim.reset(turretAngle);
    this.pendingDx = 0;
  }

  setPhraseCount(n: number): void {
    this.phraseCount = n;
  }

  /** A phrase key (1..4) pressed since the last call; -1 if none. Consumed. */
  takeQuickChat(): number {
    const v = this.chatPick;
    this.chatPick = -1;
    return v;
  }

  /** Q (-1) / E (+1) pressed since the last call, else 0. Consumed. */
  takeSpawnStep(): number {
    const v = this.spawnStep;
    this.spawnStep = 0;
    return v;
  }

  /** Scoreboard key held. */
  get tabHeld(): boolean {
    return this.down.has('Tab');
  }

  /** True once per Esc press. */
  takeEscape(): boolean {
    const v = this.escPressed;
    this.escPressed = false;
    return v;
  }

  /** Forget held keys and buttons (a menu opened over the battle, focus lost). */
  release(): void {
    this.down.clear();
    this.extras.centerPressed = false;
    this.extras.mouseFire = false;
    this.pendingDx = 0;
  }

  /** True once per F3 press. */
  takeDebugToggle(): boolean {
    const v = this.debugPressed;
    this.debugPressed = false;
    return v;
  }

  /** True once per F1 press. */
  takeHelpToggle(): boolean {
    const v = this.helpPressed;
    this.helpPressed = false;
    return v;
  }

  /** Builds the input for one sim tick. Edge-triggered keys and mouse movement are consumed. */
  sample(tank: Readonly<AimRef>): Readonly<TankInput> {
    const ex = this.extras;
    if (this.scheme.mouse) {
      if (ex.centerPressed) this.aim.reset(0);
      else if (this.pendingDx !== 0) this.aim.move(this.pendingDx, this.sensitivity, tank.turretAngle);
      this.pendingDx = 0;
      ex.aimAngle = this.locked ? this.aim.angle : null;
      if (!this.locked) this.aim.reset(tank.turretAngle);
    } else {
      ex.aimAngle = null;
    }
    sampleScheme(this.scheme, (c) => this.down.has(c), ex, this.input);
    ex.centerPressed = false;
    return this.input;
  }
}

function isTyping(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}
