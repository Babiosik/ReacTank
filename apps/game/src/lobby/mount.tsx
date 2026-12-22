import './lobby.css';
import { createRoot } from 'react-dom/client';
import type { GameConfig, MatchSettings, PlayerProgress } from '@tanks/shared';
import type { Graphics } from '../app/Graphics';
import type { Loadout } from '../app/storage';
import type { GaragePreview } from '../render/GaragePreview';
import { Garage } from './Garage';
import { LobbyApp } from './LobbyApp';
import { SettingsPanel } from './SettingsMenu';

/** What the lobby asks the app to start. `team` is the preferred team (online and offline). */
export type StartRequest = ({ offline: MatchSettings; seed?: number } | { create: MatchSettings } | { roomId: string }) & { team?: number };

export interface LobbyProps {
  serverUrl: string;
  config: GameConfig;
  preview: GaragePreview;
  gfx: Graphics;
  /** Shown once on top (e.g. why the last battle ended). */
  message?: string;
  onStart: (req: StartRequest) => Promise<void>;
}

/**
 * Mounts the React lobby. React lives only here and in the garage panel:
 * the battle loop never touches it, and the lobby tree is unmounted while a
 * battle runs. Returns the unmount function.
 */
export function mountLobby(parent: HTMLElement, props: LobbyProps): () => void {
  const host = document.createElement('div');
  host.className = 'lobby-root';
  parent.append(host);
  const root = createRoot(host);
  root.render(<LobbyApp {...props} />);
  return () => {
    root.unmount();
    host.remove();
  };
}

export interface GarageModalProps {
  config: GameConfig;
  preview: GaragePreview;
  loadout: Loadout;
  /** Owned items: only these can be picked mid-battle (buying happens in the lobby). */
  progress: Readonly<PlayerProgress>;
  onChange: (l: Loadout) => void;
  onClose: () => void;
  note: string;
}

/** Mid-battle settings (Esc → Налаштування): the lobby's settings panel. Returns the unmount function. */
export function mountSettings(host: HTMLElement, onClose: () => void): () => void {
  const root = createRoot(host);
  root.render(
    <div className="ui">
      <SettingsPanel onClose={onClose} inBattle />
    </div>,
  );
  return () => root.unmount();
}

/** Mid-battle garage (Esc → Гараж): the same panel as in the lobby, in a modal. */
export function mountGarage(host: HTMLElement, props: GarageModalProps): () => void {
  const root = createRoot(host);
  root.render(<GarageModal {...props} />);
  return () => root.unmount();
}

function GarageModal(props: GarageModalProps) {
  return (
    <div className="ui garage-modal">
      <div className="panel">
        <div className="panel-head">
          <h2>Гараж</h2>
          <button className="btn ghost" onClick={props.onClose}>
            Закрити (Esc)
          </button>
        </div>
        <Garage
          config={props.config}
          preview={props.preview}
          initial={props.loadout}
          onChange={props.onChange}
          note={props.note}
          progress={props.progress}
          buyHint="Купівля — у гаражі лобі"
        />
      </div>
    </div>
  );
}
