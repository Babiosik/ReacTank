import { AutoQuality } from '../perf/AutoQuality';
import { Effects } from '../render/Effects';
import { MaterialFactory } from '../render/MaterialFactory';
import { detectInitialLevel, QUALITY_ORDER, QUALITY_PRESETS, type QualityLevel } from '../render/quality';
import { RenderContext } from '../render/RenderContext';
import { TextureStore } from '../render/textures';
import { settings } from './settings';

export type QualityChoice = QualityLevel | 'auto';

/**
 * Everything render-related that outlives a battle: the one WebGL renderer
 * (lobby garage preview and battles share it), the preset-aware material
 * factory, effects and auto-quality. Preset changes are serialized.
 */
export class Graphics {
  readonly ctx: RenderContext;
  readonly textures = new TextureStore();
  readonly factory: MaterialFactory;
  readonly effects: Effects;
  readonly auto: AutoQuality;
  choice: QualityChoice;
  level: QualityLevel;
  /** Shown while a preset rebuild runs (set by the battle HUD). */
  onBusy: (busy: boolean) => void = () => {};
  /** After every preset change (the battle view re-checks blob shadows). */
  onPresetApplied: () => void = () => {};
  private switching: Promise<void> = Promise.resolve();

  constructor(container: HTMLElement) {
    this.choice = settings.current.graphics.quality;
    this.ctx = new RenderContext(container, QUALITY_PRESETS.low);
    this.level = this.choice === 'auto' ? detectInitialLevel(this.ctx.gl) : this.choice;
    this.factory = new MaterialFactory(QUALITY_PRESETS[this.level], this.textures);
    this.effects = new Effects(this.factory);
    this.effects.setLevel(this.level);
    this.auto = new AutoQuality({
      setScale: (s) => this.ctx.setRenderScale(s),
      downgrade: () => {
        const i = QUALITY_ORDER.indexOf(this.level);
        if (i <= 0) return false;
        void this.applyLevel(QUALITY_ORDER[i - 1]!);
        return true;
      },
    });
    this.auto.enabled = this.choice === 'auto';
    this.ctx.setRenderScale(this.manualScale);
    // Settings menu or the account copy changed the graphics section.
    settings.subscribe(() => {
      const g = settings.current.graphics;
      if (g.quality !== this.choice) this.applyChoice(g.quality);
      else if (!this.auto.enabled) this.ctx.setRenderScale(g.renderScale);
    });
  }

  /** Render scale while quality is manual (auto-quality owns it otherwise). */
  private get manualScale(): number {
    return this.choice === 'auto' ? 1 : settings.current.graphics.renderScale;
  }

  /** Initial preset (call once before the first frame). */
  init(): Promise<void> {
    return this.applyLevel(this.level);
  }

  applyLevel(next: QualityLevel): Promise<void> {
    // Serialize rebuilds so rapid changes never interleave.
    this.switching = this.switching.then(async () => {
      this.onBusy(true);
      try {
        this.level = next;
        this.effects.setLevel(next);
        await this.ctx.applyPreset(QUALITY_PRESETS[next], this.factory, this.effects);
        this.auto.hold(performance.now());
        this.onPresetApplied();
      } catch (err) {
        console.error('Failed to apply quality preset', next, err);
      } finally {
        this.onBusy(false);
      }
    });
    return this.switching;
  }

  setChoice(q: QualityChoice): void {
    settings.update({ graphics: { quality: q } });
  }

  private applyChoice(q: QualityChoice): void {
    this.choice = q;
    this.auto.enabled = q === 'auto';
    this.auto.scale = 1;
    this.ctx.setRenderScale(this.manualScale);
    void this.applyLevel(q === 'auto' ? detectInitialLevel(this.ctx.gl) : q);
  }

  get blobShadows(): boolean {
    return QUALITY_PRESETS[this.level].shadows === 'blob';
  }

  /** Glowing effects (supply drop light pillars): every preset but low. */
  get glow(): boolean {
    return QUALITY_PRESETS[this.level].materials !== 'lambert';
  }
}
