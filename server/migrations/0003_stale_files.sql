-- Files to delete once `delete_after` has passed, unless a live deck uses them
-- (server/lib/deckFiles.ts): replaced versions of a deck, and uploads that never
-- became one.
create table if not exists stale_files (
  path text primary key,
  session_id text not null,
  created_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  delete_after text not null
);

create index if not exists idx_stale_files_delete_after on stale_files (delete_after);
create index if not exists idx_stale_files_session_id on stale_files (session_id);
