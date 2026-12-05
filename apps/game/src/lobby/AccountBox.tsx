import { useState, useSyncExternalStore, type FormEvent } from 'react';
import { account } from '../app/account';

/** Lobby header: who is signed in (or "guest"), sign in / out. */
export function AccountBox({ serverUrl, online }: { serverUrl: string; online: boolean }) {
  useSyncExternalStore(
    (fn) => account.subscribe(fn),
    () => account.version,
  );
  const [open, setOpen] = useState(false);
  const user = account.user;
  if (user) {
    return (
      <div className="account">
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
