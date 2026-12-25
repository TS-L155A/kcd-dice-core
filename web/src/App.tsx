import { useCallback, useEffect, useMemo, useState } from 'react';
import { getRequiredMinBankScore, getValidSelectionOptions, scoreSelection } from 'kcd-dice-core';
import type { DieInstance, GameAction, GameState } from 'kcd-dice-core';
import Dice3D from './Dice3D';
import Coin3D from './Coin3D';
import './Dice3D.css';
import { ArrowDownToLine, BookOpen, Copy, Dices, LogIn, RotateCw, ShieldAlert, Swords, Users, Wifi, WifiOff, X } from 'lucide-react';

const API = (import.meta.env.VITE_API_URL || window.location.origin).replace(/\/$/, '');
const BOT = (import.meta.env.VITE_BOT_USERNAME || 'kcd2_farkle_bot').replace(/^@/, '');
const tg = window.Telegram?.WebApp;

type Room = {
  code: string;
  status: 'waiting' | 'active' | 'finished';
  game_state: GameState | null;
  players: { id: string; name: string; kind?: 'human' | 'bot'; online?: boolean }[];
  host_id: string;
  target_score: 2000 | 4000 | 8000;
  turn_time_limit: number;
  turn_deadline: number | null;
  coin_side: "heads" | "tails" | null;
  first_player_id: string | null;
  coin_revealed: boolean;
};

type ServerMessage =
  | { type: 'ROOM_UPDATED'; room: Room }
  | { type: 'GAME_UPDATED'; state: GameState; events: unknown[]; roll?: boolean; botPassPending?: boolean }
  | { type: 'BOT_TURN_STARTED' }
  | { type: 'BOT_ACTION_PREVIEW'; selectedDieIds: string[]; actionLabel: string }
  | { type: 'HUMAN_ACTION_PREVIEW'; playerId: string; selectedDieIds: string[]; actionLabel: string }
  | { type: 'BOT_TURN_FINISHED' }
  | { type: 'BUST_WARNING'; message: string };

function authHeaders(): HeadersInit {
  return { 'Content-Type': 'application/json', Authorization: `tma ${tg?.initData ?? ''}` };
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(authHeaders());
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  const response = await fetch(`${API}${path}`, { ...init, headers });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || body.error || `Request failed: ${response.status}`);
  return body as T;
}

export default function App() {
  const [room, setRoom] = useState<Room | null>(null);
  const [game, setGame] = useState<GameState | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [rolling, setRolling] = useState(false);
  const [coinAnimationFinished, setCoinAnimationFinished] = useState(false);
  const [rollKey, setRollKey] = useState(0);
  const [botThinking, setBotThinking] = useState(false);
  const [botActionLabel, setBotActionLabel] = useState('');
  const [botPreviewIds, setBotPreviewIds] = useState<string[]>([]);
  const [humanPreview, setHumanPreview] = useState<{ playerId: string; selectedDieIds: string[]; actionLabel: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [connected, setConnected] = useState(false);
  const [roomInput, setRoomInput] = useState('');
  const [notice, setNotice] = useState('');
  const [scorePopup, setScorePopup] = useState<{ playerId: string; points: number; key: number } | null>(null);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [clockNow, setClockNow] = useState(Date.now());

  const me = useMemo(() => {
    try {
      const raw = new URLSearchParams(tg?.initData ?? '').get('user');
      return raw ? JSON.parse(raw) as { id: number; first_name?: string } : null;
    } catch { return null; }
  }, []);
  const myId = me ? `tg:${me.id}` : '';
  const activePlayer = game?.players[game.activePlayerIndex];
  const isMyTurn = !!game && activePlayer?.id === myId;
  const rolledDice = game?.turn.dice.filter(d => d.status === 'rolled') ?? [];
  const score = useMemo(() => {
    const values = rolledDice.filter(d => selected.includes(d.id)).map(d => d.value!);
    return scoreSelection(values);
  }, [rolledDice, selected]);
  const selectedPoints = score?.totalPoints ?? 0;
  const canSelect = game?.status === 'awaiting_decision' && isMyTurn && !botThinking;
  const canAutoSelect = canSelect && rolledDice.length > 0;
  const requiredBankScore = game && activePlayer ? getRequiredMinBankScore(game.config, activePlayer) : 0;
  const canBankSelected = selectedPoints > 0 && !!game && game.turn.turnScore + selectedPoints >= requiredBankScore;

  const showingHumanPreview = !!humanPreview && humanPreview.playerId !== myId && !botThinking;
  const coinTossPending = !!game && !!room && room.status === 'active' && !room.coin_revealed && !!room.first_player_id;
  useEffect(() => { const timer = window.setInterval(() => setClockNow(Date.now()), 250); return () => window.clearInterval(timer); }, []);
  const secondsLeft = room?.turn_deadline ? Math.max(0, Math.ceil((room.turn_deadline - clockNow) / 1000)) : null;

  useEffect(() => {
    if (!humanPreview || humanPreview.actionLabel === 'Выбирает кости…' || humanPreview.actionLabel === 'Думает над ходом…') return;
    const visibleMs = humanPreview.actionLabel === 'Бросает кости…' ? 1700 : 650;
    const timer = window.setTimeout(() => {
      setHumanPreview(current => current === humanPreview ? null : current);
    }, visibleMs);
    return () => window.clearTimeout(timer);
  }, [humanPreview]);

  useEffect(() => {
    if (!coinTossPending) {
      setCoinAnimationFinished(false);
      return;
    }
    const animation = window.setTimeout(() => setCoinAnimationFinished(true), 2600);
    return () => window.clearTimeout(animation);
  }, [coinTossPending, room?.first_player_id]);

  useEffect(() => {
    if (!coinTossPending || !coinAnimationFinished || !room?.code || !tg?.initData) return;

    // Keep the result on screen for two full seconds after the coin has landed.
    const timer = window.setTimeout(() => {
      const syncRoom = (nextRoom: Room) => {
        setRoom(nextRoom);
        setGame(nextRoom.game_state);
        setSelected([]);
      };
      void api<Room>(`/api/rooms/${room.code}/coin-done`, { method: 'POST' })
        .then(syncRoom)
        .catch(() => {
          window.setTimeout(() => {
            void api<Room>(`/api/rooms/${room.code}/coin-done`, { method: 'POST' }).then(syncRoom).catch(() => undefined);
          }, 700);
        });
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [coinTossPending, coinAnimationFinished, room?.code]);

  useEffect(() => {
    if (!room?.code || !game || !isMyTurn || !canSelect || !tg?.initData) return;
    void api('/api/rooms/' + encodeURIComponent(room.code) + '/preview', {
      method: 'POST',
      body: JSON.stringify({ selectedDieIds: selected }),
    }).catch(() => undefined);
  }, [selected, room?.code, game?.turn.turnNumber, game?.status, isMyTurn, canSelect]);

  const acceptRoom = useCallback((next: Room) => {
    window.localStorage.setItem('kcd-dice-room', next.code);
    setRoom(next);
    setGame(next.game_state);
    setSelected([]);
  }, []);

  const loadRoom = useCallback(async (code: string) => {
    const next = await api<Room>(`/api/rooms/${encodeURIComponent(code)}/join`, { method: 'POST' });
    acceptRoom(next);
  }, [acceptRoom]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const startParam = tg?.initDataUnsafe?.start_param
      || hashParams.get('tgWebAppStartParam')
      || params.get('startapp');
    const savedCode = window.localStorage.getItem('kcd-dice-room') || '';
    const code = (startParam || savedCode).toUpperCase();
    if (code && /^(?:[A-HJ-NP-Z2-9]{4}|[A-F0-9]{10})$/.test(code)) void loadRoom(code).catch(e => setError(e.message));
  }, [loadRoom]);

  useEffect(() => {
    if (!room?.code || !tg?.initData) return;
    let socket: WebSocket | undefined;
    let stopped = false;
    let retry: number | undefined;
    const connect = async () => {
      try {
        const { ticket } = await api<{ ticket: string }>('/api/ws-ticket?code=' + encodeURIComponent(room.code), { method: 'POST' });
        if (stopped) return;
        const wsBase = API.replace(/^http/, 'ws');
        socket = new WebSocket(`${wsBase}/ws/rooms/${room.code}?ticket=${encodeURIComponent(ticket)}`);
        socket.onopen = () => setConnected(true);
        socket.onclose = () => {
          setConnected(false);
          if (!stopped) retry = window.setTimeout(connect, 1800);
        };
        socket.onerror = () => setConnected(false);
        socket.onmessage = event => {
          const message = JSON.parse(event.data) as ServerMessage;
          if (message.type === 'ROOM_UPDATED') acceptRoom(message.room);
          if (message.type === 'BOT_TURN_STARTED') {
            setBotThinking(true);
            setBotActionLabel('Соперник ходит…');
            setBotPreviewIds([]);
          }
          if (message.type === 'HUMAN_ACTION_PREVIEW' && message.playerId !== myId) {
            setHumanPreview(message);
          }
          if (message.type === 'BOT_ACTION_PREVIEW') {
            setBotThinking(true);
            setBotActionLabel(message.actionLabel);
            setBotPreviewIds(message.selectedDieIds);
          }
          if (message.type === 'BOT_TURN_FINISHED') {
            setBotThinking(false);
            setBotActionLabel('');
            setBotPreviewIds([]);
          }
          if (message.type === 'BUST_WARNING') {
            setNotice(message.message);
            window.setTimeout(() => setNotice(current => current === message.message ? '' : current), 2400);
          }
          if (message.type === 'GAME_UPDATED') {
            for (const event of message.events) {
              if (event && typeof event === 'object' && 'type' in event && event.type === 'points_banked' && 'playerId' in event && 'bankedPoints' in event) {
                const banked = event as { playerId: string; bankedPoints: number };
                setScorePopup({ playerId: banked.playerId, points: banked.bankedPoints, key: Date.now() });
              }
            }
            setGame(message.state);
            setRoom(current => current ? { ...current, status: message.state.status === 'finished' ? 'finished' : 'active', game_state: message.state } : current);
            setSelected([]);
            const nextPlayer = message.state.players[message.state.activePlayerIndex];
            const botStillActive = message.state.status !== 'finished' && nextPlayer?.kind === 'bot';
            setBotThinking(botStillActive || !!message.botPassPending);
            if (!botStillActive) {
              setBotActionLabel('');
              setBotPreviewIds([]);
            }
            if (message.roll) {
              setRolling(true);
              setRollKey(current => current + 1);
              window.setTimeout(() => setRolling(false), 1600);
            }
          }
        };
      } catch {
        if (!stopped) retry = window.setTimeout(connect, 2500);
      }
    };
    void connect();
    return () => {
      stopped = true;
      if (retry) window.clearTimeout(retry);
      socket?.close();
    };
  }, [room?.code, acceptRoom]);

  const runAction = async (action: GameAction, animate = false) => {
    if (!room || busy) return;
    setBusy(true);
    setError('');
    if (animate) tg?.HapticFeedback?.impactOccurred('medium');
    try {
      const result = await api<{ state: GameState; events: unknown[] }>(`/api/rooms/${room.code}/actions`, {
        method: 'POST', body: JSON.stringify(action),
      });
      setGame(result.state);
      setRoom(current => current ? { ...current, status: result.state.status === 'finished' ? 'finished' : 'active', game_state: result.state } : current);
      setSelected([]);

    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось выполнить действие');
    } finally {
      setRolling(false);
      setBusy(false);
    }
  };

  const createRoom = async () => {
    setBusy(true); setError('');
    try {
      const created = await api<Room>('/api/rooms', { method: 'POST' });
      acceptRoom(created);
    } catch (e) { setError(e instanceof Error ? e.message : 'Ошибка создания комнаты'); }
    finally { setBusy(false); }
  };

  const joinRoom = async (code: string) => {
    setBusy(true); setError('');
    try {
      const joined = await api<Room>(`/api/rooms/${encodeURIComponent(code.toUpperCase())}/join`, { method: 'POST' });
      acceptRoom(joined);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось войти в комнату'); }
    finally { setBusy(false); }
  };

  const setRoomConfig = async (targetScore: 2000 | 4000 | 8000, turnTimeLimit = room?.turn_time_limit ?? 60) => {
    if (!room || busy || room.status !== 'waiting' || room.host_id !== myId) return;
    setBusy(true); setError('');
    try {
      const updated = await api<Room>(`/api/rooms/${room.code}/config`, {
        method: 'POST', body: JSON.stringify({ targetScore, turnTimeLimit }),
      });
      acceptRoom(updated);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось изменить длительность партии'); }
    finally { setBusy(false); }
  };

  const startGame = async () => {
    if (!room || busy || room.host_id !== myId || room.players.length < 2 || room.players.length > 8) return;
    setBusy(true); setError('');
    try {
      const started = await api<Room>(`/api/rooms/${room.code}/start`, { method: 'POST' });
      acceptRoom(started);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось начать партию'); }
    finally { setBusy(false); }
  };

  const setTargetScore = (targetScore: 2000 | 4000 | 8000) => void setRoomConfig(targetScore);
  const setTurnTimeLimit = (limit: number) => void setRoomConfig(room?.target_score ?? 2000, limit);

  const addBot = async (difficulty: 'hard' | 'easy') => {
    if (!room || busy || room.host_id !== myId || room.players.length >= 8) return;
    setBusy(true); setError('');
    try {
      const updated = await api<Room>(`/api/rooms/${room.code}/bot`, {
        method: 'POST', body: JSON.stringify({ difficulty }),
      });
      acceptRoom(updated);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось добавить соперника'); }
    finally { setBusy(false); }
  };

  const skipDisconnected = async () => {
    if (!room || busy) return;
    setBusy(true); setError('');
    try {
      const result = await api<{ state: GameState; events: unknown[] }>(`/api/rooms/${room.code}/skip-turn`, { method: 'POST' });
      setGame(result.state);
      setRoom(current => current ? { ...current, game_state: result.state } : current);
      setSelected([]);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось пропустить ход'); }
    finally { setBusy(false); }
  };

  const removeBot = async (botId: string) => {
    if (!room || busy || room.host_id !== myId) return;
    setBusy(true); setError('');
    try {
      const updated = await api<Room>(`/api/rooms/${room.code}/remove-bot`, { method: 'POST', body: JSON.stringify({ botId }) });
      acceptRoom(updated);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось удалить бота'); }
    finally { setBusy(false); }
  };

  const leaveRoom = async () => {
    if (!room || busy) return;
    setBusy(true); setError('');
    try {
      await api<Room>(`/api/rooms/${room.code}/leave`, { method: 'POST' });
      window.localStorage.removeItem('kcd-dice-room');
      setRoom(null); setGame(null); setSelected([]);
    } catch (e) { setError(e instanceof Error ? e.message : 'Не удалось выйти из комнаты'); }
    finally { setBusy(false); }
  };

  const autoSelect = () => {
    if (!game || !canAutoSelect) return;
    const options = getValidSelectionOptions(game.turn.dice);
    const best = [...options].sort((a, b) =>
      b.breakdown.totalPoints - a.breakdown.totalPoints || b.dieIds.length - a.dieIds.length
    )[0];
    if (best) setSelected([...best.dieIds]);
  };

  const inviteUrl = room && BOT ? `https://t.me/${BOT}?startapp=${room.code}` : '';
  const copyInvite = async () => {
    if (!inviteUrl) { setNotice('Нужно указать VITE_BOT_USERNAME в настройках Mini App.'); return; }
    try { await navigator.clipboard.writeText(inviteUrl); setNotice('Ссылка скопирована'); }
    catch { setNotice(inviteUrl); }
  };

  const toggleDie = (die: DieInstance) => {
    if (!canSelect || die.status !== 'rolled') return;
    setSelected(current => current.includes(die.id) ? current.filter(id => id !== die.id) : [...current, die.id]);
  };

  if (!tg?.initData) {
    return <main className="app-frame">
      <header className="brand"><div className="brand-mark"><Dices /></div><div><span className="eyebrow">A GAME OF CHANCE</span><h1>TAVERN DICE</h1></div></header>
      <section className="welcome-panel">
        <div className="ornament">✦　✦　✦</div>
        <h2>Вход только через Telegram</h2>
        <p>Открой игру из Telegram Mini App — так мы сможем безопасно определить игроков и синхронизировать партию.</p>
        <span className="small-note"><ShieldAlert size={15} /> Telegram WebApp initData не найден</span>
      </section>
    </main>;
  }

  return <main className="app-frame">
    <header className="topbar">
      <div className="brand"><div className="brand-mark"><Dices /></div><div><span className="eyebrow">A GAME OF CHANCE</span><h1>TAVERN DICE</h1></div></div>
      <div className={`connection ${connected ? 'online' : ''}`}>{connected ? <Wifi size={14} /> : <WifiOff size={14} />}<span>{connected ? 'LIVE' : 'CONNECTING'}</span></div>
    </header>

    {!room ? <section className="welcome-panel">
      <div className="ornament">✦　✦　✦</div>
      <span className="eyebrow">WELCOME, {me?.first_name?.toUpperCase() || 'TRAVELLER'}</span>
      <h2>Сыграем партию?</h2>
      <p>Собери друга за столом. Бросай кости, набирай очки и не жадничай — удача любит смелых.</p>
      <button className="primary-button wide" onClick={createRoom} disabled={busy}><Users size={18} /> Создать комнату</button>
      <div className="join-divider"><span>ИЛИ ПРИСОЕДИНИТЬСЯ</span></div>
      <form className="join-form" onSubmit={e => { e.preventDefault(); if (roomInput.trim()) void joinRoom(roomInput.trim()); }}>
        <input value={roomInput} onChange={e => setRoomInput(e.target.value.toUpperCase())} placeholder="4-СИМВОЛЬНЫЙ КОД" maxLength={4} />
        <button className="secondary-button" disabled={busy || roomInput.trim().length !== 4}><LogIn size={16} /> Войти</button>
      </form>
    </section> : <>
      <section className="room-strip">
        <div><span className="eyebrow">ROOM</span><strong>{room.code}</strong></div>
        <div className="room-tools">
          <button className="icon-button rules-trigger" onClick={() => setRulesOpen(true)}><BookOpen size={16} /> Комбинации</button>
          <button className="icon-button" onClick={copyInvite}><Copy size={16} /> Пригласить</button>
        </div>
      </section>
      <section className="scoreboard">
        {room.players.map((player, index) => {
          const state = game?.players.find(p => p.id === player.id);
          const active = game && game.turn.playerId === player.id && game.status !== 'finished';
          return <div className={`player-card ${active ? 'active-player' : ''}`} key={player.id}>
            <div className="player-avatar">{index === 0 ? '♜' : '♞'}</div>
            <div className="player-meta"><span>{player.name}{player.id === myId ? ' · ВЫ' : ''}</span><strong>{state?.totalScore ?? 0}</strong><small className={player.kind === 'bot' || player.online ? 'player-online' : 'player-offline'}>{player.kind === 'bot' ? 'БОТ' : player.online ? 'В СЕТИ' : 'НЕ В СЕТИ'}</small></div>
            {room.status === 'waiting' && player.kind === 'bot' && room.host_id === myId && <button className="remove-bot-button" disabled={busy} onClick={() => void removeBot(player.id)} aria-label={`Удалить ${player.name}`}>×</button>}
            {scorePopup?.playerId === player.id && <span className="score-pop" key={scorePopup.key}>+{scorePopup.points.toLocaleString('ru-RU')}</span>}
            {active && <span className="turn-tag">ХОД</span>}
          </div>;
        })}
        {room.status === 'waiting' && <>
          <div className="waiting-player"><span className="pulse-dot" /> {room.players.length}/8 мест занято · {room.players.length < 2 ? 'Нужно минимум два игрока' : 'Можно начинать!'}</div>
          <div className="lobby-settings">
            <span className="eyebrow">ЦЕЛЬ ПАРТИИ</span>
            <div className="target-score-options">
              {[2000, 4000, 8000].map(value => <button key={value} className={`target-score-option ${room.target_score === value ? 'selected' : ''}`} disabled={busy || room.host_id !== myId} onClick={() => void setTargetScore(value as 2000 | 4000 | 8000)}>{value.toLocaleString('ru-RU')}</button>)}
            </div>
            <div className="turn-limit-setting"><span className="eyebrow">ВРЕМЯ НА ХОД</span><div className="target-score-options">{[0,30,60,90,120].map(value => <button key={value} className={`target-score-option ${room.turn_time_limit === value ? 'selected' : ''}`} disabled={busy || room.host_id !== myId} onClick={() => setTurnTimeLimit(value)}>{value === 0 ? 'Без лимита' : `${value} сек`}</button>)}</div></div>
            <span className="lobby-setting-note">{room.host_id === myId ? 'Вы — хозяин комнаты. Настройте правила и начните партию.' : 'Настройки партии выбирает хозяин комнаты.'}</span>
          </div>
          {room.host_id === myId && room.players.length < 8 && <div className="bot-choices">
            <span className="eyebrow">ИЛИ СЫГРАТЬ ПРОТИВ БОТА</span>
            <div className="bot-choice-row">
              <button className="secondary-button" disabled={busy} onClick={() => void addBot('hard')}>Генри · Сложный</button>
              <button className="secondary-button" disabled={busy} onClick={() => void addBot('easy')}>Птачек · Лёгкий</button>
            </div>
          </div>}
          {room.host_id === myId && <button className="primary-button wide lobby-start" disabled={busy || room.players.length < 2} onClick={() => void startGame()}>{room.players.length >= 2 ? 'Начать игру' : 'Ожидаем второго игрока'}</button>}
          <button className="secondary-button wide" disabled={busy} onClick={() => void leaveRoom()}>Выйти из комнаты</button>
        </>}
      </section>

      {game && game.status !== 'finished' ? <>
        <section className="table-scene">
          <div className="table-caption"><span>THE OLD BOAR TAVERN</span><span>ХОД {game.turn.turnNumber}</span></div>
          <div className="table-inlay">
            <div className={`table-message ${coinTossPending || botThinking ? 'bot-thinking' : showingHumanPreview ? 'bot-thinking' : ''}`}>{coinTossPending ? 'СУДЬБА РЕШИТ, КТО НАЧНЁТ' : botThinking ? (botActionLabel || 'Соперник ходит…') : showingHumanPreview ? humanPreview!.actionLabel : isMyTurn ? 'ВАШ ХОД' : `ХОДИТ ${activePlayer?.name?.toUpperCase() ?? 'СОПЕРНИК'}`}</div>
            {coinTossPending ? <div className={`first-player-scene ${coinAnimationFinished ? 'is-finished' : ''}`} aria-live="polite">
              <div className="first-player-spinner">⚔</div>
              <div className="coin-result">{coinAnimationFinished ? 'ПЕРВЫЙ ИГРОК ВЫБРАН' : 'Выбираем первого игрока…'}</div>
              <div className="coin-winner-banner">Первым ходит <strong>{room.players.find(player => player.id === room.first_player_id)?.name ?? 'игрок'}</strong></div>
            </div> : <Dice3D
              dice={game.turn.dice}
              selectedIds={botThinking ? botPreviewIds : showingHumanPreview ? humanPreview!.selectedDieIds : selected}
              rolling={rolling}
              rollKey={rollKey}
              onDieClick={toggleDie}
            />}
            {botThinking && botPreviewIds.length > 0 && <p className="table-hint bot-choice-hint">Выбрано костей: {botPreviewIds.length}</p>}
            {showingHumanPreview && humanPreview!.selectedDieIds.length > 0 && <p className="table-hint bot-choice-hint">Соперник выбрал костей: {humanPreview!.selectedDieIds.length}</p>}
            {!botThinking && game.status === 'awaiting_roll' && <p className="table-hint">{isMyTurn ? 'Все кости готовы к броску' : 'Соперник принимает решение'}</p>}
            {!botThinking && game.status === 'awaiting_decision' && <p className="table-hint">{isMyTurn ? 'Выбери очковые кости на столе' : 'Ожидаем выбор соперника'}</p>}
          </div>
          {secondsLeft !== null && activePlayer?.kind === 'human' && <div className={`turn-countdown ${secondsLeft <= 10 ? 'urgent' : ''}`}><span>ВРЕМЯ НА ХОД</span><strong>{Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}</strong></div>}
          {room.turn_time_limit === 0 && room.host_id === myId && activePlayer?.id !== myId && activePlayer?.kind === 'human' && <button className="secondary-button wide" disabled={busy} onClick={() => void skipDisconnected()}>Пропустить ход отключённого игрока</button>}
          <div className="table-score"><span>ОЧКИ ЭТОГО ХОДА</span><strong>{(game.turn.turnScore + selectedPoints).toLocaleString('ru-RU')}</strong></div>
          {selected.length > 0 && <div className={`selection-preview ${score ? '' : 'is-invalid'}`}>
            {score ? `Выбранная комбинация: +${selectedPoints.toLocaleString('ru-RU')} очков` : 'Выбранные кости не образуют допустимую комбинацию'}
          </div>}
        </section>

        {isMyTurn && !coinTossPending && <section className="action-panel">
          {game.status === 'awaiting_roll' ? <button className="primary-button wide" disabled={busy} onClick={() => void runAction({ type: 'ROLL_DICE' }, true)}><Dices size={20} /> Бросить кости</button> :
            <div className="action-grid">
              <button className="secondary-button" disabled={busy || selectedPoints === 0 || botThinking} onClick={() => void runAction({ type: 'KEEP_AND_ROLL', selectedDieIds: selected }, true)}><RotateCw size={17} /> Оставить и бросить</button>
              <button className="primary-button" disabled={busy || !canBankSelected || botThinking} onClick={() => void runAction({ type: 'KEEP_AND_BANK', selectedDieIds: selected })}><ArrowDownToLine size={17} /> Забрать очки</button>
            </div>}
          {game.status === 'awaiting_decision' && <>
            <button className="auto-button" disabled={busy || !canAutoSelect} onClick={autoSelect}>Автовыбор комбинации</button>
            <div className="selection-note">Выбрано костей: {selected.length} из {rolledDice.length}. {score ? `Выбор принесёт ${selectedPoints.toLocaleString('ru-RU')} очков.` : 'Выбери допустимую комбинацию.'} Минимум для записи: {game.config.minBankScore} очков.</div>
          </>}
        </section>}
      </> : game?.status === 'finished' ? <section className="welcome-panel result-panel">
        <div className="ornament">✦　✦　✦</div><h2>{game.winnerId === myId ? 'Победа!' : game.isDraw ? 'Ничья!' : 'Партия окончена'}</h2>
        <p>{game.players.find(p => p.id === game.winnerId)?.name ?? 'Результат партии'}</p>
        <ol className="final-placements">{[...game.players].sort((x,y) => y.totalScore-x.totalScore).map((player,index) => <li key={player.id}><span>{index+1}. {player.name}</span><strong>{player.totalScore.toLocaleString('ru-RU')}</strong></li>)}</ol>
        <button className="secondary-button" onClick={() => { setRoom(null); setGame(null); }}>В лобби</button>
      </section> : null}
      <div className="bottom-note"><Swords size={14} /> {game?.finalRound ? 'ФИНАЛЬНЫЙ РАУНД' : `ИГРА ДО ${(game?.config.targetScore ?? room.target_score).toLocaleString('ru-RU')} ОЧКОВ`} <span>·</span> {room.players.length}/8 ИГРОКОВ</div>
    </>}

    {rulesOpen && <div className="rules-backdrop" role="presentation" onClick={() => setRulesOpen(false)}>
      <section className="rules-modal" role="dialog" aria-modal="true" aria-labelledby="rules-title" onClick={event => event.stopPropagation()}>
        <header className="rules-header">
          <div><span className="eyebrow">TAVERN DICE · ПАМЯТКА</span><h2 id="rules-title">Комбинации и очки</h2></div>
          <button className="rules-close" aria-label="Закрыть" onClick={() => setRulesOpen(false)}><X size={20} /></button>
        </header>

        <div className="rules-content">
          <section className="rules-section">
            <h3>Одиночные кости</h3>
            <div className="rules-score-row"><span className="rules-die">1</span><span>Одна единица</span><strong>100</strong></div>
            <div className="rules-score-row"><span className="rules-die">5</span><span>Одна пятёрка</span><strong>50</strong></div>
            <p className="rules-muted">Одиночные 2, 3, 4 и 6 очков не дают.</p>
          </section>

          <section className="rules-section">
            <h3>Три и более одинаковых</h3>
            <div className="rules-table-wrap">
              <table className="rules-table">
                <thead><tr><th>Кости</th><th>3 шт.</th><th>4 шт.</th><th>5 шт.</th><th>6 шт.</th></tr></thead>
                <tbody>
                  <tr><th>1 ×</th><td>1 000</td><td>2 000</td><td>4 000</td><td>8 000</td></tr>
                  <tr><th>2 ×</th><td>200</td><td>400</td><td>800</td><td>1 600</td></tr>
                  <tr><th>3 ×</th><td>300</td><td>600</td><td>1 200</td><td>2 400</td></tr>
                  <tr><th>4 ×</th><td>400</td><td>800</td><td>1 600</td><td>3 200</td></tr>
                  <tr><th>5 ×</th><td>500</td><td>1 000</td><td>2 000</td><td>4 000</td></tr>
                  <tr><th>6 ×</th><td>600</td><td>1 200</td><td>2 400</td><td>4 800</td></tr>
                </tbody>
              </table>
            </div>
            <p className="rules-muted">Каждая дополнительная одинаковая кость удваивает стоимость тройки.</p>
          </section>

          <section className="rules-section">
            <h3>Последовательности</h3>
            <div className="rules-straight"><div className="rules-dice">{[1,2,3,4,5].map(n => <span key={n}>{n}</span>)}</div><strong>500</strong></div>
            <div className="rules-straight"><div className="rules-dice">{[2,3,4,5,6].map(n => <span key={n}>{n}</span>)}</div><strong>750</strong></div>
            <div className="rules-straight"><div className="rules-dice">{[1,2,3,4,5,6].map(n => <span key={n}>{n}</span>)}</div><strong>1 500</strong></div>
          </section>

          <section className="rules-section">
            <h3>Полезно помнить</h3>
            <ul className="rules-list">
              <li>Можно складывать несколько комбинаций в одном броске.</li>
              <li>Можно отложить часть очковых костей, а остальные перебросить.</li>
              <li>Если выпал бросок без очковых комбинаций — очки текущего хода сгорают.</li>
              <li>Если отложены все 6 костей, можно снова бросить все шесть («горячие кости»).</li>
              <li>Минимум для записи очков за ход: <strong>{game?.config.minBankScore ?? 150}</strong>.</li>
            </ul>
            <p className="rules-muted rules-footnote">Три пары, две тройки и фулл-хаус отдельными комбинациями не считаются. Комбинировать кости из разных бросков нельзя.</p>
          </section>
        </div>
        <button className="primary-button wide rules-done" onClick={() => setRulesOpen(false)}>Понятно</button>
      </section>
    </div>}
    {error && <div className="toast error-toast" role="alert">{error}</div>}
    {notice && <button className="toast notice-toast" onClick={() => setNotice('')}>{notice}</button>}
    <footer>FORTUNE FAVOURS THE BOLD</footer>
  </main>;
}
