-- The schema of everything that shipped before migrations existed. `if not exists`,
-- so that volumes created back then adopt the sequence as a no-op.
--
-- Timestamps are text in the format of JS's Date#toISOString(): the routes compare
-- them with it as strings.
create table if not exists sessions (
  id text primary key,
  pdf_path text not null default '',
  pdf_url text not null default '',
  filename text not null,
  total_slides integer not null,
  current_slide integer not null default 1,
  controller_token text not null,
  passphrase text not null,
  note_prefix text not null default 'note:',
  local integer not null default 0,
  user_id text,
  status text not null default 'active',
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now','+24 hours'))
);

create index if not exists idx_sessions_expires_at on sessions (expires_at);

create table if not exists newsletter_signups (
  email text primary key,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
