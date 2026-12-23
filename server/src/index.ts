import { randomBytes, randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import { z } from 'zod';
import { createGame, dispatch, GameError, type GameAction, type GameState } from 'kcd-dice-core';
import { inTransaction, migrate, pool } from './db.js';
import { verifyTelegramInitData, type TelegramUser } from './auth.js';

const botToken = process.env.TELEGRAM_BOT_TOKEN;
if (!botToken) throw new Error('TELEGRAM_BOT_TOKEN is required.');

const app = Fastify({ logger: true });
const clients = new Map<string, Set<{ send: (data: string) => void; readyState: number }>>();
const websocketTickets = new Map<string, { telegramUserId: number; expiresAt: number }>();

await app.register(cors, {
  origin: process.env.WEB_APP_ORIGIN?.split(',') ?? false,
});
await app.register(websocket);

app.decorateRequest('telegramUser', null);
app.addHook('preHandler', async (request, reply) => {
  if (request.url === '/health' || request.url.startsWith('/ws/')) return;
  const authorization = request.headers.authorization;
  const initData = authorization?.startsWith('tma ') ? authorization.slice(4) : '';
  try {
    const user = verifyTelegramInitData(
      initData,
      botToken,
      Number(process.env.TELEGRAM_INIT_DATA_MAX_AGE_SECONDS ?? 86_400),
    );
    (request as typeof request & { telegramUser: TelegramUser }).telegramUser = user;
  } catch (error) {
    return reply.code(401).send({ error: error instanceof Error ? error.message : 'Unauthorized' });
  }
});

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ROLL_DICE') }),
  z.object({ type: z.literal('KEEP_AND_ROLL'), selectedDieIds: z.array(z.string()).min(1).max(6) }),
  z.object({ type: z.literal('KEEP_AND_BANK'), selectedDieIds: z.array(z.string()).min(1).max(6) }),
  z.object({ type: z.literal('FORFEIT') }),
]);

function displayName(user: TelegramUser): string {
  return [user.first_name, user.last_name].filter(Boolean).join(' ').slice(0, 80);
}
function playerId(user: TelegramUser): string {
  return `tg:${user.id}`;
}
function roomCode(): string {
  return randomBytes(5).toString('hex').toUpperCase();
}
function broadcast(code: string, payload: unknown): void {
  const message = JSON.stringify(payload);
  for (const socket of clients.get(code) ?? []) {
    if (socket.readyState === 1) socket.send(message);
  }
}
async function roomSnapshot(code: string) {
  const result = await pool.query(
    `SELECT r.code, r.status, r.game_state, r.created_at,
            COALESCE(json_agg(json_build_object('id', p.telegram_id::text, 'name', p.display_name)
              ORDER BY p.joined_at) FILTER (WHERE p.telegram_id IS NOT NULL), '[]') AS players
       FROM rooms r LEFT JOIN room_players p ON p.room_code = r.code
      WHERE r.code = $1 GROUP BY r.code`,
    [code],
  );
  return result.rows[0] ?? null;
}

app.get('/health', async () => ({ status: 'ok' }));

app.post('/api/ws-ticket', async (request) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const ticket = randomBytes(32).toString('hex');
  websocketTickets.set(ticket, { telegramUserId: user.id, expiresAt: Date.now() + 60_000 });
  return { ticket, expiresInSeconds: 60 };
});

app.post('/api/rooms', async (request, reply) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const code = roomCode();
  await inTransaction(async (client) => {
    await client.query(
      'INSERT INTO rooms(code, owner_telegram_id, status) VALUES($1, $2, $3)',
      [code, user.id, 'waiting'],
    );
    await client.query(
      'INSERT INTO room_players(room_code, telegram_id, display_name) VALUES($1, $2, $3)',
      [code, user.id, displayName(user)],
    );
  });
  return reply.code(201).send(await roomSnapshot(code));
});

app.post('/api/rooms/:code/join', async (request, reply) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const params = z.object({ code: z.string().regex(/^[A-F0-9]{10}$/) }).parse(request.params);
  const snapshot = await inTransaction(async (client) => {
    const roomResult = await client.query('SELECT * FROM rooms WHERE code = $1 FOR UPDATE', [params.code]);
    const room = roomResult.rows[0];
    if (!room) return { error: 'ROOM_NOT_FOUND' as const };
    const existing = await client.query(
      'SELECT 1 FROM room_players WHERE room_code = $1 AND telegram_id = $2',
      [params.code, user.id],
    );
    if (existing.rowCount === 0) {
      const count = await client.query('SELECT COUNT(*)::int AS count FROM room_players WHERE room_code = $1', [params.code]);
      if (room.status !== 'waiting' || count.rows[0].count >= 2) return { error: 'ROOM_UNAVAILABLE' as const };
      await client.query(
        'INSERT INTO room_players(room_code, telegram_id, display_name) VALUES($1, $2, $3)',
        [params.code, user.id, displayName(user)],
      );
      const players = await client.query(
        'SELECT telegram_id, display_name FROM room_players WHERE room_code = $1 ORDER BY joined_at',
        [params.code],
      );
      if (players.rowCount === 2) {
        const game = createGame({
          id: randomUUID(),
          players: players.rows.map((p) => ({
            id: `tg:${p.telegram_id}`,
            name: p.display_name,
            kind: 'human' as const,
          })),
        });
        await client.query(
          "UPDATE rooms SET status = 'active', game_state = $2, updated_at = NOW() WHERE code = $1",
          [params.code, JSON.stringify(game)],
        );
        for (const event of game.events) {
          await client.query('INSERT INTO game_events(room_code, event) VALUES($1, $2)', [params.code, JSON.stringify(event)]);
        }
      }
    }
    return { ok: true };
  });
  if ('error' in snapshot) return reply.code(snapshot.error === 'ROOM_NOT_FOUND' ? 404 : 409).send({ error: snapshot.error });
  const state = await roomSnapshot(params.code);
  broadcast(params.code, { type: 'ROOM_UPDATED', room: state });
  return state;
});

app.get('/api/rooms/:code', async (request, reply) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const { code } = z.object({ code: z.string().regex(/^[A-F0-9]{10}$/) }).parse(request.params);
  const membership = await pool.query(
    'SELECT 1 FROM room_players WHERE room_code = $1 AND telegram_id = $2',
    [code, user.id],
  );
  if (!membership.rowCount) return reply.code(404).send({ error: 'ROOM_NOT_FOUND' });
  const room = await roomSnapshot(code);
  if (!room) return reply.code(404).send({ error: 'ROOM_NOT_FOUND' });
  return room;
});

app.post('/api/rooms/:code/actions', async (request, reply) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const { code } = z.object({ code: z.string().regex(/^[A-F0-9]{10}$/) }).parse(request.params);
  const action = actionSchema.parse(request.body) as GameAction;
  try {
    const result = await inTransaction(async (client) => {
      const roomResult = await client.query('SELECT status, game_state FROM rooms WHERE code = $1 FOR UPDATE', [code]);
      const room = roomResult.rows[0];
      if (!room || room.status !== 'active' || !room.game_state) throw new Error('ROOM_NOT_ACTIVE');
      const membership = await client.query(
        'SELECT 1 FROM room_players WHERE room_code = $1 AND telegram_id = $2',
        [code, user.id],
      );
      if (!membership.rowCount) throw new Error('NOT_A_ROOM_MEMBER');
      const game = room.game_state as GameState;
      const transition = dispatch(game, action, playerId(user));
      await client.query(
        'UPDATE rooms SET game_state = $2, status = $3, updated_at = NOW() WHERE code = $1',
        [code, JSON.stringify(transition.state), transition.state.status === 'finished' ? 'finished' : 'active'],
      );
      for (const event of transition.events) {
        await client.query('INSERT INTO game_events(room_code, event) VALUES($1, $2)', [code, JSON.stringify(event)]);
      }
      return { state: transition.state, events: transition.events };
    });
    broadcast(code, { type: 'GAME_UPDATED', ...result });
    return result;
  } catch (error) {
    if (error instanceof GameError) return reply.code(400).send({ error: error.code, message: error.message });
    if (error instanceof Error && error.message === 'ROOM_NOT_ACTIVE') return reply.code(409).send({ error: error.message });
    if (error instanceof Error && error.message === 'NOT_A_ROOM_MEMBER') return reply.code(404).send({ error: error.message });
    throw error;
  }
});

app.get('/api/rooms/:code/events', async (request, reply) => {
  const user = (request as typeof request & { telegramUser: TelegramUser }).telegramUser;
  const { code } = z.object({ code: z.string().regex(/^[A-F0-9]{10}$/) }).parse(request.params);
  const membership = await pool.query('SELECT 1 FROM room_players WHERE room_code = $1 AND telegram_id = $2', [code, user.id]);
  if (!membership.rowCount) return reply.code(404).send({ error: 'ROOM_NOT_FOUND' });
  const events = await pool.query(
    'SELECT id, event, created_at FROM game_events WHERE room_code = $1 ORDER BY id',
    [code],
  );
  return events.rows;
});

app.get('/ws/rooms/:code', { websocket: true }, (socket, request) => {
  const { code } = z.object({ code: z.string().regex(/^[A-F0-9]{10}$/) }).parse(request.params);
  const { ticket } = z.object({ ticket: z.string().length(64) }).parse(request.query);
  const session = websocketTickets.get(ticket);
  websocketTickets.delete(ticket);
  if (!session || session.expiresAt < Date.now()) {
    socket.close(1008, 'Invalid or expired WebSocket ticket');
    return;
  }
  void pool.query('SELECT 1 FROM room_players WHERE room_code = $1 AND telegram_id = $2', [code, session.telegramUserId])
    .then((membership) => {
      if (!membership.rowCount) {
        socket.close(1008, 'Not a room member');
        return;
      }
      const roomClients = clients.get(code) ?? new Set();
      roomClients.add(socket);
      clients.set(code, roomClients);
      socket.on('close', () => {
        roomClients.delete(socket);
        if (roomClients.size === 0) clients.delete(code);
      });
      void roomSnapshot(code).then((room) => socket.send(JSON.stringify({ type: 'ROOM_UPDATED', room })));
    })
    .catch((error: unknown) => {
      app.log.error(error);
      socket.close(1011, 'Internal error');
    });
});

const port = Number(process.env.PORT ?? 3000);
await migrate();
await app.listen({ port, host: '0.0.0.0' });

const shutdown = async () => {
  await app.close();
  await pool.end();
};
process.once('SIGINT', () => void shutdown());
process.once('SIGTERM', () => void shutdown());
