import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { firstWinStatus, formatWait, rankProgress, type GameConfig } from '@tanks/shared';
import { account } from '../app/account';
import { RankIcon } from './Garage';

/** Rank insignia + name, the bar to the next rank and the crystal balance (signed-in players). */
function RankBox({ config, xp, crystals }: { config: GameConfig; xp: number; crystals: number }) {
  const p = rankProgress(config.progression, xp);
  const tip = p.next ? `${xp} XP · до «${p.next.name}» ще ${p.next.xp - xp} XP` : `${xp} XP · найвищий ранг`;
  return (
    <div className="rank-box" title={tip}>
      <RankIcon config={config} rank={p.rank} size={22} />
      <div className="rank-text">
        <span className="rank-name">{p.def.name}</span>
        <div className="rank-bar">
          <div style={{ transform: `scaleX(${p.fraction})` }} />
        </div>
      </div>
      <span className="crystals" title="Кристали">
        💎 {crystals}
      </span>
    </div>
  );
}

/** «Бонус дня доступний» / «Наступний бонус через 5 год 12 хв» (first win of the day, see firstWinStatus). */
function FirstWinBadge({ config, lastWinBonusAt }: { config: GameConfig; lastWinBonusAt: number | null | undefined }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);
  const p = config.progression;
  if (p.firstWinMultiplier <= 1) return null;
  const s = firstWinStatus(lastWinBonusAt, now, p.dayTimeZone);
  const tip = `Перша виграна гра за день: ×${p.firstWinMultiplier} досвіду й кристалів (день починається опівночі, ${p.dayTimeZone})`;
  return s.available ? (
    <span className="first-win on" title={tip}>
      ×{p.firstWinMultiplier} Бонус дня доступний
    </span>
  ) : (
    <span className="first-win" title={tip}>
      Наступний бонус через {formatWait(s.nextAt! - now)}
    </span>
  );
}

/** Lobby header: who is signed in (or "guest") with rank and crystals, sign in / out. */
export function AccountBox({ serverUrl, online, config }: { serverUrl: string; online: boolean; config: GameConfig }) {
  useSyncExternalStore(
    (fn) => account.subscribe(fn),
    () => account.version,
  );
  const [open, setOpen] = useState(false);
  const user = account.user;
  if (user) {
    return (
      <div className="account">
        <RankBox config={config} xp={user.progress.xp} crystals={user.progress.crystals} />
        <FirstWinBadge config={config} lastWinBonusAt={user.progress.lastWinBonusAt} />
        <span className="account-name" title="Статистика пишеться в акаунт">
          👤 {user.name}
        </span>
        <button className="btn ghost small" onClick={() => account.logout()}>
          Вийти
        </button>
      </div>
    );
  }
  return (
    <div className="account">
      <span className="muted">Гість</span>
      <button className="btn small" disabled={!online} title={online ? '' : 'Сервер недоступний'} onClick={() => setOpen(true)}>
        Увійти
      </button>
      {open && <LoginModal serverUrl={serverUrl} onClose={() => setOpen(false)} />}
    </div>
  );
}

function LoginModal({ serverUrl, onClose }: { serverUrl: string; onClose: () => void }) {
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const err = await account.login(serverUrl, login, password);
    setBusy(false);
    if (err) setError(err);
    else onClose();
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form className="panel modal login" onSubmit={submit}>
        <div className="panel-head">
          <h2>Вхід в акаунт</h2>
        </div>
        <p className="muted">Акаунт створює адмін. З акаунтом нік і гараж зберігаються на сервері, а матчі — в історії.</p>
        <label className="field">
          Логін
          <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="username" autoFocus required />
        </label>
        <label className="field">
          Пароль
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
        </label>
        {error && <div className="notice error">{error}</div>}
        <div className="actions">
          <button type="button" className="btn ghost" onClick={onClose}>
            Скасувати
          </button>
          <button type="submit" className="btn primary" disabled={busy}>
            {busy ? 'Вхід…' : 'Увійти'}
          </button>
        </div>
      </form>
    </div>
  );
}
