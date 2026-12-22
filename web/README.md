# Tavern Dice Mini App

React + Vite Telegram Mini App for the multiplayer dice game.

## Local development

1. Start PostgreSQL and the backend from `../server`.
2. Copy `.env.example` to `.env` and set `VITE_API_URL` and `VITE_BOT_USERNAME`.
3. Run `npm install`, then `npm run dev`.
4. Open the HTTPS Vite URL through a Telegram Mini App configured with BotFather. Telegram init data is required; the app intentionally does not provide a fake local identity.

The game table uses CSS 3D dice and a lightweight roll animation, avoiding a heavy WebGL scene on mobile devices. All dice outcomes and scoring are produced by the server-side game engine.
