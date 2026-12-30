-- Decks shared by link to page through alone (server/routes/handouts.ts).
create table if not exists handouts (
  id text primary key,
  pdf_path text not null default '',
  filename text not null,
  total_slides integer not null,
  plugins text not null default '{}',
  owner_token text not null,
  user_id text,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at text not null
);

create index if not exists idx_handouts_expires_at on handouts (expires_at);
