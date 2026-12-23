# Cloudflare backend

The Worker is the HTTP API and Telegram initData verification boundary. Each room is a Durable Object with its own SQLite storage and WebSocket connections. The existing TypeScript game engine is imported directly.

## Local development

1. Run npm install in this directory.
2. Configure TELEGRAM_BOT_TOKEN with `npx wrangler secret put TELEGRAM_BOT_TOKEN` (or a local .dev.vars file; never commit it).
3. Set WEB_APP_ORIGIN in wrangler.toml to the frontend origin.
4. Run npm run dev.

## Deploy

1. Authenticate with `npx wrangler login`.
2. Set WEB_APP_ORIGIN to the Cloudflare Pages domain.
3. Set the BotFather token with `npx wrangler secret put TELEGRAM_BOT_TOKEN`.
4. Run `npm run deploy`.
5. Deploy web/ to Cloudflare Pages with VITE_API_URL set to the Worker URL and VITE_BOT_USERNAME=kcd2_farkle_bot.

## Storage

The first version deliberately stores room state, players, one-time WebSocket tickets and event history in each Durable Object SQLite database. D1 is not needed for authoritative room state: the room object is the transaction and concurrency boundary. D1 can be introduced later for global profiles, leaderboards and aggregate statistics.
