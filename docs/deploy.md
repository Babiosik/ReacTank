# Playing together and deploy

Back to [README](../README.md). Protocol details: [networking.md](networking.md).

## Playing together

The server is authoritative: the simulation and the bots run only there, clients send inputs. One Colyseus room =
one battle (settings in the room metadata). When a player leaves, the bot takes the seat back (after a 20 s
reconnect window).

### Same LAN

On your PC (the host):

```bash
pnpm dev:all           # = pnpm dev:server + pnpm dev in one terminal; Vite listens on 0.0.0.0:5173
```

You open `http://localhost:5173`, create a battle; the friend opens `http://<your-LAN-IP>:5173` (`ipconfig` shows the
IP) and joins it from the list. Windows asks to allow Node through the firewall the first time: allow it on private networks (ports 5173 and 2567).

### Over the internet with Tailscale (friend connects to your PC)

1. Both install [Tailscale](https://tailscale.com) and log in to the same tailnet (or share your machine with the
   friend from the admin console).
2. On your PC: `pnpm dev:all`; `tailscale ip -4` prints your address (100.x.y.z), or use the
   MagicDNS name.
3. The friend opens `http://100.x.y.z:5173` (the lobby points the WebSocket at the same host, port 2567).

No port forwarding; traffic is end-to-end encrypted by Tailscale. A match is ~55 kbit/s down per player.

### A cheap VPS

```bash
pnpm build:server                                  # -> apps/server/dist/server.mjs (deps bundled)
VITE_SERVER_URL=wss://tanks-ws.example.com pnpm build   # client -> apps/game/dist
```

Copy `server.mjs` to the VPS (Node 20+, any 512 MB box), run `PORT=2567 node server.mjs` (as a systemd service,
or `pm2`). Serve `apps/game/dist` as static files. With a domain, Caddy does TLS for both (browsers on an https page
need `wss://`):

```
tanks.example.com    { root * /srv/tanks; file_server }
tanks-ws.example.com { reverse_proxy localhost:2567 }
```

Without a domain: plain `http://<vps-ip>` for the static files and build the client with
`VITE_SERVER_URL=ws://<vps-ip>:2567` (open port 2567 in the VPS firewall).

