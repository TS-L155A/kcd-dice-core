import { createGame, dispatch, getActivePlayer, chooseBotAction, GameError, type GameAction, type GameState, type DieFace } from "../../src/index.ts";

interface Env {
  ROOMS: DurableObjectNamespace;
  TELEGRAM_BOT_TOKEN: string;
  WEB_APP_ORIGIN: string;
  TELEGRAM_INIT_DATA_MAX_AGE_SECONDS?: string;
}
interface TelegramUser { id: number; first_name: string; last_name?: string; username?: string; }
const json = (data: unknown, status = 200) => Response.json(data, { status });
const pid = (id: string) => "tg:" + id;

async function sign(keyBytes: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message)));
}
async function verifyInitData(raw: string, token: string, maxAge: number): Promise<TelegramUser> {
  const params = new URLSearchParams(raw);
  const hash = params.get("hash");
  const date = Number(params.get("auth_date"));
  const now = Math.floor(Date.now() / 1000);
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash) || !Number.isInteger(date) || date <= 0 || date > now + 60 || now - date > maxAge) {
    throw new Error("Invalid or expired Telegram initData.");
  }
  const check = [...params.entries()].filter(([key]) => key !== "hash")
    .sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => key + "=" + value).join("\n");
  const secret = await sign(new TextEncoder().encode("WebAppData"), token);
  const expected = await sign(secret, check);
  const supplied = Uint8Array.from(hash.match(/.{2}/g) ?? [], v => parseInt(v, 16));
  if (supplied.length !== expected.length || !supplied.every((v, i) => v === expected[i])) throw new Error("Telegram initData signature verification failed.");
  const rawUser = params.get("user");
  if (!rawUser) throw new Error("Telegram user is missing.");
  const user: unknown = JSON.parse(rawUser);
  if (!user || typeof user !== "object" || !("id" in user) || typeof user.id !== "number" ||
      !Number.isSafeInteger(user.id) || !("first_name" in user) || typeof user.first_name !== "string") throw new Error("Invalid Telegram user.");
  return user as TelegramUser;
}
function displayName(user: TelegramUser): string { return [user.first_name, user.last_name].filter(Boolean).join(" ").slice(0, 80) || "Игрок"; }
function newCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  return [...crypto.getRandomValues(new Uint8Array(4))].map(v => alphabet[v & 31]).join("");
}
function stub(env: Env, code: string): DurableObjectStub { return env.ROOMS.get(env.ROOMS.idFromName(code)); }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get("Origin") ?? "";
    const headers = new Headers({
      "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
      "Access-Control-Allow-Headers": "Authorization,Content-Type",
      "Access-Control-Max-Age": "86400", Vary: "Origin",
    });
    if (origin && (env.WEB_APP_ORIGIN === "*" || origin === env.WEB_APP_ORIGIN)) headers.set("Access-Control-Allow-Origin", origin);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
    if (url.pathname === "/health") return json({ status: "ok", runtime: "cloudflare-workers" });
    const websocketPath = url.pathname.match(/^\/ws\/rooms\/((?:[A-HJ-NP-Z2-9]{4}|[A-F0-9]{10}))$/);
    if (websocketPath && request.headers.get("Upgrade")?.toLowerCase() === "websocket") {
      return stub(env, websocketPath[1]!).fetch("https://room.internal/ws" + url.search, { headers: { Upgrade: "websocket" } });
    }

    let user: TelegramUser;
    try {
      const auth = request.headers.get("Authorization") ?? "";
      if (!auth.startsWith("tma ") || !env.TELEGRAM_BOT_TOKEN) throw new Error("Unauthorized");
      user = await verifyInitData(auth.slice(4), env.TELEGRAM_BOT_TOKEN, Number(env.TELEGRAM_INIT_DATA_MAX_AGE_SECONDS ?? 86400));
    } catch (error) { return json({ error: error instanceof Error ? error.message : "Unauthorized" }, 401); }

    let response: Response;
    const headersToRoom = { "X-Player-Id": String(user.id), "X-Player-Name": displayName(user), "Content-Type": "application/json" };
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      response = json({ error: "ROOM_CODE_GENERATION_FAILED" }, 503);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const code = newCode();
        const candidate = await stub(env, code).fetch("https://room.internal/create?code=" + code, { method: "POST", headers: headersToRoom });
        if (candidate.status !== 409) {
          response = candidate;
          break;
        }
      }
    } else if (url.pathname === "/api/ws-ticket" && request.method === "POST") {
      const code = url.searchParams.get("code") ?? "";
      response = /^(?:[A-HJ-NP-Z2-9]{4}|[A-F0-9]{10})$/.test(code)
        ? await stub(env, code).fetch("https://room.internal/ticket", { method: "POST", headers: headersToRoom })
        : json({ error: "INVALID_ROOM_CODE" }, 400);
    } else {
      const match = url.pathname.match(/^\/api\/rooms\/((?:[A-HJ-NP-Z2-9]{4}|[A-F0-9]{10}))(?:\/(join|actions|events|bot|remove-bot|leave|skip-turn|preview|config|start|coin-done))?$/);
      if (match) {
        const target = match[2] ?? "room";
        response = await stub(env, match[1]!).fetch("https://room.internal/" + target, {
          method: request.method, headers: headersToRoom,
          body: request.method === "POST" ? await request.text() : undefined,
        });
      } else response = json({ error: "NOT_FOUND" }, 404);
    }
    const resultHeaders = new Headers(response.headers);
    headers.forEach((value, key) => resultHeaders.set(key, value));
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: resultHeaders });
  },
};

const AI_START_DELAY_MS = 1000;
const AI_ACTION_DELAY_MS = 500;
const AI_ROLL_ANIMATION_MS = 1600;
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export class GameRoom {
  private sql: SqlStorage;
  private botTurnInProgress = false;
  private actionInProgress = false;
  constructor(private state: DurableObjectState, _env: Env) {
    this.sql = state.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS room (code TEXT PRIMARY KEY, status TEXT NOT NULL, game_state TEXT, created_at TEXT NOT NULL, target_score INTEGER NOT NULL DEFAULT 2000)");
    try { this.sql.exec("ALTER TABLE room ADD COLUMN turn_time_limit INTEGER NOT NULL DEFAULT 0"); } catch { /* exists */ }
    try { this.sql.exec("ALTER TABLE room ADD COLUMN turn_deadline INTEGER"); } catch { /* exists */ }
    try { this.sql.exec("ALTER TABLE room ADD COLUMN target_score INTEGER NOT NULL DEFAULT 2000"); } catch { /* column already exists */ }
    try { this.sql.exec("ALTER TABLE room ADD COLUMN coin_side TEXT"); } catch { /* column already exists */ }
    try { this.sql.exec("ALTER TABLE room ADD COLUMN first_player_id TEXT"); } catch { /* column already exists */ }
    try { this.sql.exec("ALTER TABLE room ADD COLUMN coin_revealed INTEGER NOT NULL DEFAULT 1"); } catch { /* column already exists */ }
    this.sql.exec("CREATE TABLE IF NOT EXISTS players (telegram_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, joined_at TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, event TEXT NOT NULL, created_at TEXT NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS ws_tickets (ticket TEXT PRIMARY KEY, telegram_id TEXT NOT NULL, expires_at INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS player_presence (telegram_id TEXT PRIMARY KEY, last_seen INTEGER NOT NULL)");
  }
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url), id = request.headers.get("X-Player-Id") ?? "";
    if (url.pathname === "/create" && request.method === "POST") {
      const code = url.searchParams.get("code") ?? "";
      if (!id || !/^(?:[A-HJ-NP-Z2-9]{4}|[A-F0-9]{10})$/.test(code)) return json({ error: "INVALID_CREATE" }, 400);
      const created = this.state.storage.transactionSync(() => {
        if (this.room()) return false;
        this.sql.exec("INSERT INTO room(code,status,created_at,turn_time_limit) VALUES(?, 'waiting', ?, 60)", code, new Date().toISOString());
        this.sql.exec("INSERT INTO players(telegram_id,display_name,joined_at) VALUES(?,?,?)", id, request.headers.get("X-Player-Name") ?? "Игрок", new Date().toISOString());
        this.sql.exec("INSERT INTO player_presence(telegram_id,last_seen) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET last_seen=excluded.last_seen", id, Date.now());
        return true;
      });
      if (!created) return json({ error: "ROOM_CODE_COLLISION" }, 409);
      return json(this.snapshot(), 201);
    }
    if (url.pathname === "/ws") return this.connectWebSocket(request);
    if (!id) return json({ error: "UNAUTHORIZED" }, 401);
    if (url.pathname === "/join" && request.method === "POST") {
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        if (!room) return "not_found" as const;
        if (!this.isMember(id)) {
          const count = Number(this.sql.exec("SELECT COUNT(*) AS n FROM players").toArray()[0]?.n ?? 0);
          if (room.status !== "waiting" || count >= 8) return "unavailable" as const;
          this.sql.exec("INSERT INTO players(telegram_id,display_name,joined_at) VALUES(?,?,?)", id, request.headers.get("X-Player-Name") ?? "Игрок", new Date().toISOString());
          this.sql.exec("INSERT INTO player_presence(telegram_id,last_seen) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET last_seen=excluded.last_seen", id, Date.now());
        }
        return "ok" as const;
      });
      if (result === "not_found") return json({ error: "ROOM_NOT_FOUND" }, 404);
      if (result === "unavailable") return json({ error: "ROOM_UNAVAILABLE" }, 409);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      return json(this.snapshot());
    }
    if (url.pathname === "/config" && request.method === "POST") {
      if (!this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
      let targetScore: number;
      let turnTimeLimit: number;
      try {
        const body = await request.json() as { targetScore?: unknown; turnTimeLimit?: unknown };
        if (![2000, 4000, 8000].includes(Number(body.targetScore))) return json({ error: "INVALID_TARGET_SCORE" }, 400);
        if (![0, 30, 60, 90, 120].includes(Number(body.turnTimeLimit ?? 60))) return json({ error: "INVALID_TURN_TIME_LIMIT" }, 400);
        targetScore = Number(body.targetScore);
        turnTimeLimit = Number(body.turnTimeLimit ?? 60);
      } catch { return json({ error: "INVALID_TARGET_SCORE" }, 400); }
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
        if (!room || room.status !== "waiting") return "unavailable" as const;
        if (String(host?.telegram_id ?? "") !== id) return "forbidden" as const;
        this.sql.exec("UPDATE room SET target_score=?,turn_time_limit=?", targetScore, turnTimeLimit);
        return "ok" as const;
      });
      if (result === "unavailable") return json({ error: "ROOM_UNAVAILABLE" }, 409);
      if (result === "forbidden") return json({ error: "HOST_ONLY" }, 403);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      return json(this.snapshot());
    }
    if (url.pathname === "/start" && request.method === "POST") {
      if (!this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
        const players = this.sql.exec("SELECT telegram_id,display_name FROM players ORDER BY rowid").toArray();
        if (!room || room.status !== "waiting" || players.length < 2 || players.length > 8) return "unavailable" as const;
        if (String(host?.telegram_id ?? "") !== id) return "forbidden" as const;
        const startingPlayerIndex = crypto.getRandomValues(new Uint32Array(1))[0]! % players.length;
        const firstPlayerId = String(players[startingPlayerIndex]!.telegram_id);
        const coinSide = "heads";
        const game = createGame({ startingPlayerIndex, players: players.map(p => {
          const playerId = String(p.telegram_id);
          const isBot = playerId.startsWith("bot:");
          return { id: isBot ? playerId : pid(playerId), name: String(p.display_name), kind: isBot ? "bot" as const : "human" as const,
            ...(isBot ? { botDifficulty: playerId.startsWith("bot:hard:") ? "hard" as const : "easy" as const } : {}) };
        }), config: { targetScore: Number(room.target_score) } });
        this.sql.exec("UPDATE room SET status='active',game_state=?,coin_side=?,first_player_id=?,coin_revealed=0,turn_deadline=NULL", JSON.stringify(game), coinSide, firstPlayerId);
        for (const event of game.events) this.addEvent(event);
        return game as GameState;
      });
      if (result === "unavailable") return json({ error: "ROOM_UNAVAILABLE" }, 409);
      if (result === "forbidden") return json({ error: "HOST_ONLY" }, 403);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      this.broadcast({ type: "FIRST_PLAYER_SELECTED", playerId: result.turn.playerId, playerName: result.players.find(p => p.id === result.turn.playerId)?.name ?? "Игрок" });
      this.broadcast({ type: "GAME_UPDATED", state: result, events: [] });
      await this.state.storage.setAlarm(Date.now() + 7000);
      return json(this.snapshot());
    }
    if (url.pathname === "/coin-done" && request.method === "POST") {
      if (!this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        if (!room || room.status !== "active" || !room.game_state) return { error: "ROOM_UNAVAILABLE" as const };
        const game = JSON.parse(room.game_state) as GameState;
        if (room.coin_revealed) return { revealed: false as const, game };
        const active = getActivePlayer(game);
        const deadline = active.kind === "human" && room.turn_time_limit > 0 ? Date.now() + room.turn_time_limit * 1000 : null;
        this.sql.exec("UPDATE room SET coin_revealed=1,turn_deadline=?", deadline);
        return { revealed: true as const, game };
      });
      if ("error" in result) return json({ error: result.error }, 409);
      if (result.revealed) {
        this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
        const advanced = await this.advanceBots(result.game);
        await this.scheduleTurnDeadline(advanced.state);
      }
      return json(this.snapshot());
    }
    if (url.pathname === "/bot" && request.method === "POST") {
      if (!this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
      let difficulty: "easy" | "hard";
      try {
        const body = await request.json() as { difficulty?: string };
        if (body.difficulty !== "easy" && body.difficulty !== "hard") return json({ error: "INVALID_BOT" }, 400);
        difficulty = body.difficulty;
      } catch { return json({ error: "INVALID_BOT" }, 400); }
      if (this.actionInProgress || this.botTurnInProgress) return json({ error: "ACTION_IN_PROGRESS" }, 409);
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        const count = Number(this.sql.exec("SELECT COUNT(*) AS n FROM players").toArray()[0]?.n ?? 0);
        const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
        if (!room || room.status !== "waiting" || count >= 8) return "unavailable" as const;
        if (String(host?.telegram_id ?? "") !== id) return "forbidden" as const;
        const botId = `bot:${difficulty}:${crypto.randomUUID()}`;
        const baseName = difficulty === "hard" ? "Генри" : "Птачек";
        const sameNameCount = Number(this.sql.exec("SELECT COUNT(*) AS n FROM players WHERE display_name LIKE ?", baseName + "%").toArray()[0]?.n ?? 0);
        const botName = sameNameCount === 0 ? baseName : `${baseName} ${sameNameCount + 1}`;
        this.sql.exec("INSERT INTO players(telegram_id,display_name,joined_at) VALUES(?,?,?)", botId, botName, new Date().toISOString());
        return "ok" as const;
      });
      if (result === "unavailable") return json({ error: "ROOM_UNAVAILABLE" }, 409);
      if (result === "forbidden") return json({ error: "HOST_ONLY" }, 403);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      return json(this.snapshot());
    }
    if (url.pathname === "/remove-bot" && request.method === "POST") {
      const body = await request.json().catch(() => ({})) as { botId?: unknown };
      if (typeof body.botId !== "string" || !body.botId.startsWith("bot:")) return json({ error: "INVALID_BOT" }, 400);
      const result = this.state.storage.transactionSync(() => {
        const room = this.room();
        const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
        if (!room || room.status !== "waiting") return "unavailable" as const;
        if (String(host?.telegram_id ?? "") !== id) return "forbidden" as const;
        this.sql.exec("DELETE FROM players WHERE telegram_id=? AND telegram_id LIKE 'bot:%'", body.botId);
        return "ok" as const;
      });
      if (result === "unavailable") return json({ error: "ROOM_UNAVAILABLE" }, 409);
      if (result === "forbidden") return json({ error: "HOST_ONLY" }, 403);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      return json(this.snapshot());
    }
    if (url.pathname === "/skip-turn" && request.method === "POST") {
      const room = this.room();
      if (!room || room.status !== "active" || !room.game_state || room.turn_time_limit !== 0) return json({ error: "SKIP_NOT_AVAILABLE" }, 409);
      const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
      if (String(host?.telegram_id ?? "") !== id) return json({ error: "HOST_ONLY" }, 403);
      const game = JSON.parse(room.game_state) as GameState;
      const active = getActivePlayer(game);
      if (active.kind !== "human" || active.id === pid(id)) return json({ error: "SKIP_NOT_AVAILABLE" }, 409);
      const connected = this.state.getWebSockets().some(socket => {
        const attachment = socket.deserializeAttachment() as { telegramId?: string } | null;
        return attachment?.telegramId === active.id.replace(/^tg:/, "");
      });
      const lastSeen = Number(this.sql.exec("SELECT last_seen FROM player_presence WHERE telegram_id=?", active.id.replace(/^tg:/, "")).toArray()[0]?.last_seen ?? Date.now());
      if (connected || Date.now() - lastSeen < 60000) return json({ error: "PLAYER_NOT_DISCONNECTED_LONG_ENOUGH" }, 409);
      const result = dispatch(game, { type: "SKIP_TURN" }, active.id);
      this.sql.exec("UPDATE room SET game_state=?,turn_deadline=NULL", JSON.stringify(result.state));
      for (const event of result.events) this.addEvent(event);
      this.broadcast({ type: "GAME_UPDATED", state: result.state, events: result.events });
      const advanced = await this.advanceBots(result.state);
      await this.scheduleTurnDeadline(advanced.state);
      return json({ state: advanced.state, events: [...result.events, ...advanced.events] });
    }
    if (url.pathname === "/leave" && request.method === "POST") {
      const room = this.room();
      if (!room || !this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
      if (room.status === "active" && room.game_state) {
        const game = JSON.parse(room.game_state) as GameState;
        const result = dispatch(game, { type: "FORFEIT" }, pid(id));
        this.sql.exec("UPDATE room SET game_state=?,status=?", JSON.stringify(result.state), result.state.status === "finished" ? "finished" : "active");
        for (const event of result.events) this.addEvent(event);
        this.sql.exec("DELETE FROM players WHERE telegram_id=?", id);
        const advanced = await this.advanceBots(result.state);
        await this.scheduleTurnDeadline(advanced.state);
      } else {
        this.sql.exec("DELETE FROM players WHERE telegram_id=?", id);
      }
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      return json(this.snapshot());
    }
    if (!this.isMember(id)) return json({ error: "ROOM_NOT_FOUND" }, 404);
    if (url.pathname === "/room" && request.method === "GET") return json(this.snapshot());
    if (url.pathname === "/ticket" && request.method === "POST") {
      const ticket = [...crypto.getRandomValues(new Uint8Array(32))].map(v => v.toString(16).padStart(2, "0")).join("");
      this.sql.exec("DELETE FROM ws_tickets WHERE expires_at < ?", Date.now());
      this.sql.exec("INSERT INTO ws_tickets(ticket,telegram_id,expires_at) VALUES(?,?,?)", ticket, id, Date.now() + 60000);
      return json({ ticket, expiresInSeconds: 60 });
    }
    if (url.pathname === "/events" && request.method === "GET") {
      return json(this.sql.exec("SELECT id,event,created_at FROM events ORDER BY id").toArray().map(row => ({ id: row.id, event: JSON.parse(String(row.event)), created_at: row.created_at })));
    }
    if (url.pathname === "/preview" && request.method === "POST") return await this.publishHumanPreview(id, await request.json());
    if (url.pathname === "/actions" && request.method === "POST") return await this.applyAction(id, await request.json());
    return json({ error: "NOT_FOUND" }, 404);
  }
  private room(): { code: string; status: string; game_state: string | null; target_score: number; coin_side: string | null; first_player_id: string | null; coin_revealed: boolean; turn_time_limit: number; turn_deadline: number | null } | null {
    const row = this.sql.exec("SELECT code,status,game_state,target_score,coin_side,first_player_id,coin_revealed,turn_time_limit,turn_deadline FROM room LIMIT 1").toArray()[0];
    return row ? { code: String(row.code), status: String(row.status), game_state: row.game_state == null ? null : String(row.game_state), target_score: Number(row.target_score ?? 2000), coin_side: row.coin_side == null ? null : String(row.coin_side), first_player_id: row.first_player_id == null ? null : String(row.first_player_id), coin_revealed: Number(row.coin_revealed ?? 1) === 1, turn_time_limit: Number(row.turn_time_limit ?? 0), turn_deadline: row.turn_deadline == null ? null : Number(row.turn_deadline) } : null;
  }
  private snapshot() {
    const room = this.room();
    if (!room) return null;
    const host = this.sql.exec("SELECT telegram_id FROM players WHERE telegram_id NOT LIKE 'bot:%' ORDER BY rowid LIMIT 1").toArray()[0];
    return { code: room.code, status: room.status, game_state: room.game_state ? JSON.parse(room.game_state) as GameState : null,
      target_score: room.target_score, turn_time_limit: room.turn_time_limit, turn_deadline: room.turn_deadline, host_id: host ? (String(host.telegram_id).startsWith("bot:") ? String(host.telegram_id) : pid(String(host.telegram_id))) : "",
      coin_side: room.coin_side, first_player_id: room.first_player_id ? (room.first_player_id.startsWith("bot:") ? room.first_player_id : pid(room.first_player_id)) : null, coin_revealed: room.coin_revealed,
      created_at: this.sql.exec("SELECT created_at FROM room LIMIT 1").toArray()[0]?.created_at,
      players: this.sql.exec("SELECT telegram_id,display_name FROM players ORDER BY rowid").toArray().map(p => {
        const playerId = String(p.telegram_id);
        const isBot = playerId.startsWith("bot:");
        const online = isBot || this.state.getWebSockets().some(socket => {
          const attachment = socket.deserializeAttachment() as { telegramId?: string } | null;
          return attachment?.telegramId === playerId;
        });
        return { id: isBot ? playerId : pid(playerId), name: String(p.display_name), kind: isBot ? "bot" : "human", online };
      }) };
  }
  private isMember(id: string): boolean { return this.sql.exec("SELECT 1 FROM players WHERE telegram_id=?", id).toArray().length > 0; }
  private addEvent(event: unknown): void { this.sql.exec("INSERT INTO events(event,created_at) VALUES(?,?)", JSON.stringify(event), new Date().toISOString()); }
  private async publishHumanPreview(id: string, input: unknown): Promise<Response> {
    if (this.actionInProgress || this.botTurnInProgress) return json({ error: "ACTION_IN_PROGRESS" }, 409);
    const body = input as { selectedDieIds?: unknown };
    if (!Array.isArray(body?.selectedDieIds) || body.selectedDieIds.length > 6 ||
      body.selectedDieIds.some(value => typeof value !== "string")) return json({ error: "INVALID_PREVIEW" }, 400);

    const room = this.room();
    if (!room?.game_state || room.status !== "active") return json({ error: "ROOM_NOT_ACTIVE" }, 409);
    const state = JSON.parse(room.game_state) as GameState;
    const active = getActivePlayer(state);
    if (active.id !== pid(id) || active.kind !== "human" || state.status !== "awaiting_decision") {
      return json({ error: "NOT_ACTIVE_SELECTION" }, 409);
    }
    const availableIds = new Set(state.turn.dice.filter(die => die.status === "rolled").map(die => die.id));
    const selectedDieIds = body.selectedDieIds as string[];
    if (selectedDieIds.some(dieId => !availableIds.has(dieId)) || new Set(selectedDieIds).size !== selectedDieIds.length) {
      return json({ error: "INVALID_PREVIEW" }, 400);
    }
    this.broadcastExcept(id, {
      type: "HUMAN_ACTION_PREVIEW",
      playerId: pid(id),
      selectedDieIds,
      actionLabel: selectedDieIds.length ? "Выбирает кости…" : "Думает над ходом…",
    });
    return json({ ok: true });
  }

  private async applyAction(id: string, input: unknown): Promise<Response> {
    const action = input as GameAction;
    if (!action || !["ROLL_DICE","KEEP_AND_ROLL","KEEP_AND_BANK","FORFEIT"].includes(action.type)) return json({ error: "INVALID_ACTION" }, 400);
    if ((action.type === "KEEP_AND_ROLL" || action.type === "KEEP_AND_BANK") &&
      (!Array.isArray(action.selectedDieIds) || action.selectedDieIds.length < 1 || action.selectedDieIds.length > 6 || action.selectedDieIds.some(v => typeof v !== "string"))) return json({ error: "INVALID_ACTION" }, 400);
    if (this.actionInProgress || this.botTurnInProgress) return json({ error: "ACTION_IN_PROGRESS" }, 409);

    this.actionInProgress = true;
    try {
      const currentRoom = this.room();
      if (currentRoom?.game_state) {
        const currentState = JSON.parse(currentRoom.game_state) as GameState;
        const currentPlayer = getActivePlayer(currentState);
        if (currentPlayer.id === pid(id) && currentPlayer.kind === "human") {
          const selectedDieIds = action.type === "KEEP_AND_ROLL" || action.type === "KEEP_AND_BANK"
            ? [...action.selectedDieIds] : [];
          const actionLabel = action.type === "ROLL_DICE" ? "Бросает кости…"
            : action.type === "KEEP_AND_BANK" ? "Забирает очки…"
            : action.type === "KEEP_AND_ROLL" ? "Оставляет кости и бросает…"
            : "Пропускает ход…";
          this.broadcastExcept(id, {
            type: "HUMAN_ACTION_PREVIEW",
            playerId: pid(id),
            selectedDieIds,
            actionLabel,
          });
        }
      }

      let beforeRoll: GameState | null = null;
      let rolled = action.type === "ROLL_DICE" || action.type === "KEEP_AND_ROLL";
      const transition = this.state.storage.transactionSync(() => {
        const room = this.room();
        if (!room || room.status !== "active" || !room.game_state) throw new Error("ROOM_NOT_ACTIVE");
        const currentState = JSON.parse(room.game_state) as GameState;
        let result;
        if (action.type === "KEEP_AND_ROLL") {
          const kept = dispatch(currentState, action, pid(id));
          beforeRoll = kept.state;
          const rollResult = dispatch(kept.state, { type: "ROLL_DICE" }, pid(id));
          result = { state: rollResult.state, events: [...kept.events, ...rollResult.events] };
        } else {
          if (action.type === "ROLL_DICE") beforeRoll = currentState;
          result = dispatch(currentState, action, pid(id));
        }
        const changedTurn = result.state.turn.turnNumber !== currentState.turn.turnNumber;
        const nextPlayer = result.state.status === "finished" ? null : getActivePlayer(result.state);
        const wasBust = result.events.some(event => event.type === "turn_busted");
        const deadline = changedTurn && !wasBust && nextPlayer?.kind === "human" && room.turn_time_limit > 0
          ? Date.now() + room.turn_time_limit * 1000 : (changedTurn ? null : room.turn_deadline);
        this.sql.exec("UPDATE room SET game_state=?,status=?,turn_deadline=?", JSON.stringify(result.state), result.state.status === "finished" ? "finished" : "active", deadline);
        for (const event of result.events) this.addEvent(event);
        return result;
      });

      const busted = transition.events.some(event => event.type === "turn_busted");
      if (busted) {
        this.broadcast({ type: "BUST_WARNING", message: "Нет доступных комбинаций! Ход передаётся сопернику…" });
        const rolledEvent = transition.events.find(event => event.type === "dice_rolled");
        const rolledValues = new Map<string, DieFace>();
        if (rolledEvent?.type === "dice_rolled") {
          for (const die of rolledEvent.rolledDice) rolledValues.set(die.id, die.value);
        }
        const visualBase = beforeRoll as GameState | null;
        if (visualBase) {
          const visualDice = visualBase.turn.dice.map(die => {
            const value = rolledValues.get(die.id);
            return value === undefined ? die : { ...die, value, status: "rolled" as const };
          });
          const visualState: GameState = {
            ...visualBase,
            status: "awaiting_decision",
            turn: { ...visualBase.turn, rollNumber: visualBase.turn.rollNumber + 1, dice: visualDice },
          };
          this.broadcast({
            type: "GAME_UPDATED",
            state: visualState,
            events: transition.events,
            roll: rolled,
            botPassPending: true,
          });
          await delay(3000);
        }
      }

      this.broadcast({
        type: "GAME_UPDATED",
        state: transition.state,
        events: busted ? [] : transition.events,
        roll: rolled && !busted,
      });

      const advanced = await this.advanceBots(transition.state);
      await this.scheduleTurnDeadline(advanced.state);
      return json({ state: advanced.state, events: [...transition.events, ...advanced.events] });
    } catch (error) {
      if (error instanceof GameError) return json({ error: error.code, message: error.message }, 400);
      if (error instanceof Error && error.message === "ROOM_NOT_ACTIVE") return json({ error: error.message }, 409);
      throw error;
    } finally {
      this.actionInProgress = false;
    }
  }

  private async advanceBots(initial: GameState): Promise<{ state: GameState; events: GameState["events"] }> {
    let state = initial;
    const events: GameState["events"][number][] = [];
    if (this.botTurnInProgress) return { state, events };
    this.botTurnInProgress = true;

    try {
      let announcedTurn: number | null = null;
      let completedAction = false;

      for (let step = 0; step < 100 && state.status !== "finished"; step += 1) {
        const active = getActivePlayer(state);
        if (active.kind !== "bot") break;

        if (announcedTurn !== state.turn.turnNumber) {
          announcedTurn = state.turn.turnNumber;
          completedAction = false;
          this.broadcast({ type: "BOT_TURN_STARTED" });
          await delay(AI_START_DELAY_MS);
        } else if (completedAction) {
          await delay(AI_ACTION_DELAY_MS);
        }

        const action = chooseBotAction(state, active.botDifficulty);
        if (action.type === "FORFEIT" || action.type === "SKIP_TURN") {
          this.broadcast({ type: "BOT_ACTION_PREVIEW", selectedDieIds: [], actionLabel: "Соперник пропускает ход…" });
          await delay(AI_ACTION_DELAY_MS);
          const result = dispatch(state, action, active.id);
          state = result.state;
          events.push(...result.events);
          this.state.storage.transactionSync(() => {
            const room = this.room();
            if (room) this.sql.exec("UPDATE room SET game_state=?,status=?", JSON.stringify(state), state.status === "finished" ? "finished" : "active");
            for (const event of result.events) this.addEvent(event);
          });
          this.broadcast({ type: "GAME_UPDATED", state, events: result.events });
          completedAction = true;
          continue;
        }
        if (action.type === "ROLL_DICE") {
          this.broadcast({ type: "BOT_ACTION_PREVIEW", selectedDieIds: [], actionLabel: "Бросает кости…" });
          const beforeRoll = state;
          const result = dispatch(state, action, active.id);
          state = result.state;
          events.push(...result.events);
          this.state.storage.transactionSync(() => {
            const room = this.room();
            if (room) this.sql.exec("UPDATE room SET game_state=?,status=?", JSON.stringify(state), state.status === "finished" ? "finished" : "active");
            for (const event of result.events) this.addEvent(event);
          });
          const botBusted = result.events.some(event => event.type === "turn_busted");
          if (botBusted) {
            this.broadcast({ type: "BUST_WARNING", message: "Нет доступных комбинаций! Ход передаётся сопернику…" });
            const rolledEvent = result.events.find(event => event.type === "dice_rolled");
            const rolledValues = new Map<string, DieFace>();
            if (rolledEvent?.type === "dice_rolled") {
              for (const die of rolledEvent.rolledDice) rolledValues.set(die.id, die.value);
            }
            const visualDice = beforeRoll.turn.dice.map(die => {
              const value = rolledValues.get(die.id);
              return value === undefined ? die : { ...die, value, status: "rolled" as const };
            });
            const visualState: GameState = {
              ...beforeRoll,
              status: "awaiting_decision",
              turn: { ...beforeRoll.turn, rollNumber: beforeRoll.turn.rollNumber + 1, dice: visualDice },
            };
            this.broadcast({ type: "GAME_UPDATED", state: visualState, events: result.events, roll: true, botPassPending: true });
          } else {
            this.broadcast({ type: "GAME_UPDATED", state, events: result.events, roll: true });
          }
          await delay(AI_ROLL_ANIMATION_MS);
          if (botBusted) {
            this.broadcast({ type: "BOT_ACTION_PREVIEW", selectedDieIds: [], actionLabel: "Соперник пропускает ход…" });
            await delay(AI_ACTION_DELAY_MS);
            this.broadcast({ type: "GAME_UPDATED", state, events: [] });
            this.broadcast({ type: "BOT_TURN_FINISHED" });
          }
        } else {
          const selectedDieIds = action.type === "KEEP_AND_ROLL" || action.type === "KEEP_AND_BANK" ? [...action.selectedDieIds] : [];
          const actionLabel = action.type === "KEEP_AND_BANK" ? "Забирает очки…" : "Оставляет кости и бросает…";
          const shownIds: string[] = [];
          for (const dieId of selectedDieIds) {
            shownIds.push(dieId);
            this.broadcast({ type: "BOT_ACTION_PREVIEW", selectedDieIds: [...shownIds], actionLabel: "Выбирает кости…" });
            await delay(500);
          }
          this.broadcast({ type: "BOT_ACTION_PREVIEW", selectedDieIds, actionLabel });
          await delay(500);

          const result = dispatch(state, action, active.id);
          state = result.state;
          events.push(...result.events);
          this.state.storage.transactionSync(() => {
            const room = this.room();
            if (room) this.sql.exec("UPDATE room SET game_state=?,status=?", JSON.stringify(state), state.status === "finished" ? "finished" : "active");
            for (const event of result.events) this.addEvent(event);
          });
          this.broadcast({ type: "GAME_UPDATED", state, events: result.events });
        }
        completedAction = true;
      }

      return { state, events };
    } finally {
      this.botTurnInProgress = false;
    }
  }

  private async scheduleTurnDeadline(state: GameState): Promise<void> {
    const room = this.room();
    if (!room || room.status !== "active" || !room.coin_revealed || state.status === "finished") {
      await this.state.storage.deleteAlarm(); return;
    }
    const active = getActivePlayer(state);
    if (active.kind !== "human" || room.turn_time_limit <= 0) {
      this.sql.exec("UPDATE room SET turn_deadline=NULL");
      await this.state.storage.deleteAlarm(); return;
    }
    const deadline = room.turn_deadline ?? Date.now() + room.turn_time_limit * 1000;
    this.sql.exec("UPDATE room SET turn_deadline=?", deadline);
    await this.state.storage.setAlarm(deadline);
    this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
  }

  async alarm(): Promise<void> {
    const room = this.room();
    if (!room || room.status !== "active" || !room.game_state) return;
    let game = JSON.parse(room.game_state) as GameState;
    if (!room.coin_revealed) {
      const active = getActivePlayer(game);
      const deadline = active.kind === "human" && room.turn_time_limit > 0 ? Date.now() + room.turn_time_limit * 1000 : null;
      this.sql.exec("UPDATE room SET coin_revealed=1,turn_deadline=?", deadline);
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
      this.broadcast({ type: "FIRST_PLAYER_SELECTED", playerId: game.turn.playerId, playerName: active.name });
      const advanced = await this.advanceBots(game);
      await this.scheduleTurnDeadline(advanced.state);
      return;
    }
    if (this.actionInProgress || this.botTurnInProgress) {
      await this.state.storage.setAlarm(Date.now() + 250);
      return;
    }
    if (room.turn_deadline === null || room.turn_deadline > Date.now()) { await this.scheduleTurnDeadline(game); return; }
    const active = getActivePlayer(game);
    if (active.kind !== "human") { await this.scheduleTurnDeadline(game); return; }
    const result = dispatch(game, { type: "SKIP_TURN" }, active.id);
    game = result.state;
    this.sql.exec("UPDATE room SET game_state=?,status=?,turn_deadline=NULL", JSON.stringify(game), game.status === "finished" ? "finished" : "active");
    for (const event of result.events) this.addEvent(event);
    this.broadcast({ type: "TURN_TIMED_OUT", playerId: active.id });
    this.broadcast({ type: "GAME_UPDATED", state: game, events: result.events });
    const advanced = await this.advanceBots(game);
    await this.scheduleTurnDeadline(advanced.state);
  }

  private connectWebSocket(request: Request): Response {
    const ticket = new URL(request.url).searchParams.get("ticket") ?? "";
    const row = this.sql.exec("SELECT telegram_id FROM ws_tickets WHERE ticket=? AND expires_at>=?", ticket, Date.now()).toArray()[0];
    if (!row) return json({ error: "INVALID_OR_EXPIRED_TICKET" }, 401);
    this.sql.exec("DELETE FROM ws_tickets WHERE ticket=?", ticket);
    if (!this.isMember(String(row.telegram_id))) return json({ error: "NOT_A_ROOM_MEMBER" }, 403);
    const pair = new WebSocketPair(), client = pair[0], server = pair[1];
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ telegramId: String(row.telegram_id) });
    this.sql.exec("INSERT INTO player_presence(telegram_id,last_seen) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET last_seen=excluded.last_seen", String(row.telegram_id), Date.now());
    server.send(JSON.stringify({ type: "ROOM_UPDATED", room: this.snapshot() }));
    this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketClose(ws: WebSocket): Promise<void> {
    const attachment = ws.deserializeAttachment() as { telegramId?: string } | null;
    if (attachment?.telegramId) {
      this.sql.exec("INSERT INTO player_presence(telegram_id,last_seen) VALUES(?,?) ON CONFLICT(telegram_id) DO UPDATE SET last_seen=excluded.last_seen", attachment.telegramId, Date.now());
      this.broadcast({ type: "ROOM_UPDATED", room: this.snapshot() });
    }
  }
  async webSocketError(ws: WebSocket): Promise<void> { await this.webSocketClose(ws); }

  private broadcastExcept(telegramId: string, payload: unknown): void {
    const message = JSON.stringify(payload);
    for (const socket of this.state.getWebSockets()) {
      try {
        const attachment = socket.deserializeAttachment() as { telegramId?: string } | null;
        if (attachment?.telegramId !== telegramId) socket.send(message);
      } catch { /* closed socket or unavailable attachment */ }
    }
  }
  private broadcast(payload: unknown): void {
    const message = JSON.stringify(payload);
    for (const socket of this.state.getWebSockets()) { try { socket.send(message); } catch { /* closed socket */ } }
  }
}
