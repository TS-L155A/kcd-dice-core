# Tavern Dice Mini App

React + Vite Telegram Mini App for the multiplayer dice game.

## Local development

1. Start PostgreSQL and the backend from `../server`.
2. Copy `.env.example` to `.env`. Set `VITE_API_URL` when the API is hosted on a different origin, and set `VITE_BOT_USERNAME` to the Telegram bot username (without `@`). If both apps share one origin, the API URL defaults to that origin.
3. Run `npm install`, then `npm run dev`.
4. Open the HTTPS Vite URL through a Telegram Mini App configured with BotFather. Telegram init data is required; the app intentionally does not provide a fake local identity.

The game table uses CSS 3D dice and a lightweight roll animation, avoiding a heavy WebGL scene on mobile devices. All dice outcomes and scoring are produced by the server-side game engine.


## Cloudflare deployment

Set VITE_API_URL to the deployed Cloudflare Worker URL and VITE_BOT_USERNAME to kcd2_farkle_bot in the Cloudflare Pages build environment. The API is hosted separately from the static frontend.
