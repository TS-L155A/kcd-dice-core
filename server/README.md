# Multiplayer server

Fastify + PostgreSQL backend for the Telegram Mini App. It imports the root `kcd-dice-core` package; game rules remain in the engine.

## Local setup

Requires Node.js 20+ and PostgreSQL.

```bash
cp .env.example .env
# Set TELEGRAM_BOT_TOKEN from BotFather and DATABASE_URL.
cd server
npm install
npm run typecheck
npm run dev
```

The server applies `src/schema.sql` on startup. Keep the bot token only on the server; never expose it to the Mini App.

## API

All endpoints except `GET /health` require the Telegram Mini App init data in `Authorization: tma <initData>`. The signature and auth date are verified server-side.

- `POST /api/rooms` — create a private two-player room.
- `POST /api/rooms/:code/join` — join a waiting room; the game starts when player two joins.
- `GET /api/rooms/:code` — get room and game state (members only).
- `POST /api/rooms/:code/actions` — dispatch a game action for the authenticated player.
- `GET /api/rooms/:code/events` — retrieve persisted event history (members only).
- `GET /ws/rooms/:code` — receive room/game updates over WebSocket.

Room invites can use a Telegram Mini App deep link containing the room code. The frontend must send the raw `Telegram.WebApp.initData` as the authorization header. The server derives the player ID from the verified Telegram user; clients must never send an actor/player ID.

This is the initial multiplayer backend slice. Deployment hardening (TLS/reverse proxy, rate limits, migrations versioning, operational monitoring) is still required before public production use.
