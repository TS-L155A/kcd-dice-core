CREATE TABLE IF NOT EXISTS rooms (
  code VARCHAR(12) PRIMARY KEY,
  owner_telegram_id BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('waiting', 'active', 'finished')),
  game_state JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS room_players (
  room_code VARCHAR(12) NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  telegram_id BIGINT NOT NULL,
  display_name TEXT NOT NULL,
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (room_code, telegram_id)
);

CREATE TABLE IF NOT EXISTS game_events (
  id BIGSERIAL PRIMARY KEY,
  room_code VARCHAR(12) NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
  event JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS game_events_room_id_idx ON game_events(room_code, id);
