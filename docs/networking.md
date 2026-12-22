# Networking

Back to [README](../README.md). Hosting / deploy: [deploy.md](deploy.md).

## Networking (`packages/shared/src/net`, `apps/server`, `apps/game/src/net`)

- **`Match`** (shared, transport-agnostic) = **one TDM round**: world + bots, team seats, mode rules (registry
  `MODES` in `mode/rules.ts`: kill scoring and end-of-round check, time counted in ticks), participant stats (kills,
  deaths, damage, healing — via a `StatsHook` the sim calls, no allocations), the results phase, input jitter buffer,
  validation, lag compensation, snapshot/event encoding. `nextRound(seed)` builds the next round with the same
  settings, humans keep team and garage. The finished round is a **`MatchResult`** (settings, seed, `configVersion`
  hash, duration, winner, per-participant stats) — the unit stats are kept in (stage 5 stores it). Offline play
  drives the same `Match` with local input. `BattleRoom` (Colyseus) only moves bytes and calls `step()` from a
  drift-free fixed ticker (absolute schedule + accumulator; rebases after a long stall). Tests drive `Match` directly.
- **Inputs** (C→S, 30/s): `seq` + quantized axes + flags; each packet repeats the last 3 unacked inputs, so a lost
  packet costs nothing. The server validates (clamped to −1..1, seqs must increase, token-bucket rate limit, Colyseus
  `maxMessagesPerSecond`), buffers them and applies **one per tick in seq order**, not just the latest — so the
  client's replay matches. An empty buffer repeats the last input; a backlog > 2 for 0.5 s is trimmed (latency stays low).
- **Snapshots** (S→C, every 2nd tick = 15 Hz, own binary format over `DataView`): tanks (35 B each: pose quantized to
  5 mm / 1e-4 rad incl. hull pitch / roll = tilt + sway, grounded flag, HP, timers, statuses), shells (9 B), score,
  round phase, players; plus the receiver's own tank as exact doubles (incl. side / turn speed, tilt, sway state)
  and its last applied input `ackSeq`. Sandbox 5v5: **~520 B per snapshot** (max 545 B), server **~0.08 ms/tick**
  (`PROTOCOL_VERSION` 10 since stage 9a; 22 since stage 13a: the map file travels in Welcome).
  `PROTOCOL_VERSION` is bumped on any wire change and on sim/config changes an old client would mispredict.
  Events (shots, hits, explosions, kills, …) go in a separate message per snapshot interval. JSON messages: `Welcome`
  (settings, seed, tanks; a new one starts each round), `Scoreboard` (on change, ≤ 2/s, with ranks), `RoundEnd`
  (MatchResult), `Reward` (the account's XP / crystals for the round).
- **Prediction / reconciliation** (`Predictor`): the own tank runs `stepTankMotion` — the exact movement steps of
  `stepWorld` — so without outside influence the prediction is bit-identical to the server. On each snapshot it
  resets to the server state at `ackSeq` and replays the unacked inputs; the drawn pose stays continuous and the
  difference decays over ~100 ms, never faster than 4 m/s (a push from someone else's hit is not predicted and
  can move the tank ~0.5–0.8 m; it is eased in, not jerked). Teleports (death, respawn, > 4 m) snap.
- **Interpolation** (`SnapshotBuffer`, `ClockSync`): other tanks and shells are drawn 100 ms in the past between the
  two surrounding snapshots; events are released when the view reaches their tick. Own shots show muzzle flash /
  recoil / Vii charge locally right away; damage is server-only. Shells keep the direction between the two
  snapshots, so fast ones are drawn as tracers online too.
- **Lag compensation** (hitscan only, Vii, `PoseHistory`): a ring buffer of tank poses for the last 300 ms. Each
  input packet carries the server tick the client was drawing (`viewTick`); when that player's hitscan fires, the other
  tanks are moved back to that (interpolated) moment for the hit test, then restored. That is the moment the player
  actually saw — RTT + interpolation delay back, more precise than RTT/2 — clamped to 300 ms. Projectiles are not
  compensated.
- **Reconnect**: the Colyseus SDK reconnects automatically; the server keeps the tank idle for 20 s, then a bot takes
  it. A failed reconnect returns to the lobby.

## Bad network for manual testing

```bash
pnpm dev:server
pnpm netsim -- --latency 75 --jitter 25 --loss 5   # one-way ms, ±ms, % of inputs/snapshots dropped
```

Open `http://localhost:5173/?server=ws://localhost:2568`. The HUD (bottom left) shows ping, snapshot loss ↓, input
loss ↑ (reported by the server), players, and the size of the last prediction correction when it is noticeable.

What to check by hand: driving feels instant at 150 ms; no rubber-banding when driving alone; other tanks move
smoothly; your own muzzle flash is immediate while hits/explosions come from the server; with `--loss 10` it degrades
gracefully; killing the server tab or `pnpm dev:server` shows "перепідключення…" and the game resumes.
