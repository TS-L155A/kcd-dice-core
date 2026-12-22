# kcd-dice-core

Чистая игровая логика игры в кости по образцу мини-игры из **Kingdom Come: Deliverance II** (Farkle) на TypeScript — без привязки к интерфейсу, базе данных и Telegram.

Ядро реализовано как детерминированная конечная машина `dispatch(state, action, actorPlayerId, rng) => { state, events }` с полностью сериализуемым состоянием в JSON. `actorPlayerId` — доверенный ID игрока, который сервер определяет по аутентифицированному пользователю. Не принимайте его из `callback_data` или другого клиентского ввода. `DispatchResult.events` содержит события только текущего перехода; `GameState.events` хранит события пяти последних ходов, а не всю историю партии. Полную историю при необходимости сохраняйте отдельно на сервере.

## Правила игры

- Поддерживается массив из **2 и более игроков** (люди и/или боты).
- Кто ходит первым, определяется подбрасыванием монетки (через переданный RNG; для тестов и реплеев можно задать `seed` или `startingPlayerIndex`).
- У каждого игрока свой набор из **6 костей** (по умолчанию — обычные честные `1/6` на грань).
- В начале хода игрок бросает все 6 костей.
- После каждого броска нужно отложить хотя бы одну очковую кость (выбирать «мёртвые» кости запрещено) и затем либо:
  - **перебросить оставшиеся кости** (`KEEP_AND_ROLL`), рискуя потерять очки текущего хода;
  - **записать очки хода в общий счёт** (`KEEP_AND_BANK`).
- **Минимум для записи очков:** по умолчанию **150 очков** за ход (`minBankScore: 150`, режим `minBankScoreMode: 'every_turn' | 'opening_only'`).
- Если в броске нет ни одной очковой комбинации (**bust**), накопленные за ход очки сгорают и ход переходит следующему игроку.
- **Горячие кости:** если все 6 костей отложены, игрок может снова бросить все 6 и продолжать копить очки текущего хода.
- **Комбинации считаются только внутри одного броска.**
- Разрешено **дробить комбинации** (например, из `1-1-1` взять одну `1` на 100 очков и перебросить 5 костей) и добирать очковый остаток к стритам (например, `1-2-3-4-5-1` = 600, `1-2-3-4-5-5` = 550).
- **Последний ход:** когда один из игроков записывает очки и достигает цели (`targetScore`, по умолчанию `2000`), все остальные игроки получают по одному финальному ходу (`allowFinalRound: true`). Побеждает игрок с наибольшим счётом; при равенстве фиксируется ничья (`isDraw: true`, `winnerIds`).
- Поддерживается сдача партии (`FORFEIT`).

### Таблица очков

| Комбинация | Очки |
| :--- | ---: |
| Одиночная `1` | 100 |
| Одиночная `5` | 50 |
| Три `1` | 1000 |
| Три `2` / `3` / `4` / `5` / `6` | 200 / 300 / 400 / 500 / 600 |
| Четыре одинаковые | тройка × 2 |
| Пять одинаковых | тройка × 4 |
| Шесть одинаковых | тройка × 8 |
| Последовательность `1–5` | 500 |
| Последовательность `2–6` | 750 |
| Последовательность `1–6` | 1500 |

### Отличия от оригинала KCD2

- В KCD2 нет последнего ответного хода и минимального порога 150 очков для записи — здесь оба правила включены по умолчанию (и настраиваются через `GameConfig`).
- Как и в KCD2, отсутствуют комбинации классического Farkle вроде «трёх пар», «двух троек» и «фулл-хауса».
- Особые шулерские кости, значки, «Голова дьявола» (джокер) и ставки пока не реализованы.

## Кости и вероятности

Каждая кость описывается сущностью `DieDefinition` с явным распределением вероятностей по граням `1..6` и опциональным полем `metadata` (задел под будущие особые кости без переписывания цикла партии):

- `STANDARD_DIE` — честная кость (`1/6` на каждую грань).
- `createDieDefinition({ id, name, probabilities }, { normalize: true })` — создаёт и валидирует любую взвешенную кость.
- `calculateBustProbability(dice)` и `calculateExactRollStats(dice)` — **точный** расчёт вероятности сгорания, шанса на горячие кости и матожидания броска через DP с учётом весов каждой конкретной кости.

## Уровни сложности ботов

- **`easy`** — забирает все очковые кости сразу, редко рискует (останавливается при `>= 300` или если осталось `<= 3` костей, соблюдая `minBankScore`).
- **`medium`** — бережёт кости (не всегда забирает лишнюю `5`), учитывает число оставшихся костей и отставание от соперника.
- **`hard`** — выбирает откладываемые кости и решение «рисковать / записать» на основе **точного матожидания** с учётом реальных вероятностей оставшихся костей игрока и ситуации в партии (включая последний ход).

## Структура проекта

```text
src/
  types.ts     # Типы костей, правил, состояния, действий, событий и ошибок
  rng.ts       # Детерминированный генератор (Mulberry32) и defaultRng
  dice.ts      # Валидация костей, STANDARD_DIE, бросок с учётом вероятностей
  scoring.ts   # Точный подсчёт очков, валидные подмножества, DP вероятностей
  engine.ts    # Чистая конечная машина (createGame, dispatch)
  bot.ts       # Стратегии ботов (easy, medium, hard) и хелперы симуляции
  index.ts     # Точка входа (экспорт публичного API)
tests/
  dice.test.ts
  scoring.test.ts
  engine.test.ts
  bot.test.ts
```

## Быстрый пример

```ts
import {
  createGame,
  createSeededRng,
  dispatch,
  simulateBotGame,
} from 'kcd-dice-core';

const rng = createSeededRng(42);

// Партия бот vs бот
const game = createGame(
  {
    players: [
      { id: 'p1', name: 'Генри', kind: 'bot', botDifficulty: 'hard' },
      { id: 'p2', name: 'Птачек', kind: 'bot', botDifficulty: 'medium' },
    ],
    config: {
      targetScore: 2000,
      minBankScore: 150,
      minBankScoreMode: 'every_turn',
      allowFinalRound: true,
    },
  },
  rng,
);

const finished = simulateBotGame(game, rng);
console.log(finished.state.winnerId, finished.state.players.map((p) => p.totalScore));

// Ручной ход (для интеграции с Telegram)
let pvp = createGame(
  {
    players: [
      { id: 'u1', name: 'Игрок 1', kind: 'human' },
      { id: 'u2', name: 'Игрок 2', kind: 'human' },
    ],
  },
  rng,
);

const roll = dispatch(pvp, { type: 'ROLL_DICE' }, 'u1', rng);
pvp = roll.state;
// actorPlayerId сервер определяет по аутентифицированному Telegram-пользователю,
// а не принимает из callback_data. Сдаться можно только от своего имени:
// dispatch(pvp, { type: 'FORFEIT' }, 'u1', rng);
// Инкрементальные события для отправки в UI/Telegram: roll.events
```

## Установка и запуск

Требуется Node.js 20+.

```bash
npm install
npm run typecheck   # Проверка типов TypeScript (strict)
npm test            # Запуск всех тестов (Vitest)
npm run build       # Сборка пакета в dist/
```

## Что дальше (вне текущего этапа)

- Особые шулерские кости, значки (badges), «Голова дьявола» (джокер).
- Ставки и экономика.
- Telegram Bot / Telegram Mini App с использованием этого пакета.


## Telegram Mini App hosting

The multiplayer deployment uses Cloudflare Pages for the React/Vite frontend and Cloudflare Workers + Durable Objects for the API and live rooms. Each room owns its SQLite state and WebSocket connections; the TypeScript game engine remains shared from src/. See worker/README.md for setup and deployment. The server/ Fastify + PostgreSQL implementation is retained temporarily as the previous backend reference and is not part of the Cloudflare deployment.
