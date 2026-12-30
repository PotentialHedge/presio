-- Accounts (server/accounts/): the tables Better Auth expects, under names that
-- don't collide with presentations' `sessions`. Empty where accounts are off.
create table if not exists auth_users (
  id text not null primary key,
  name text not null,
  email text not null unique,
  emailVerified integer not null,
  image text,
  createdAt date not null,
  updatedAt date not null
);

create table if not exists auth_sessions (
  id text not null primary key,
  expiresAt date not null,
  token text not null unique,
  createdAt date not null,
  updatedAt date not null,
  ipAddress text,
  userAgent text,
  userId text not null references auth_users (id) on delete cascade
);
create index if not exists idx_auth_sessions_user_id on auth_sessions (userId);

create table if not exists auth_accounts (
  id text not null primary key,
  accountId text not null,
  providerId text not null,
  userId text not null references auth_users (id) on delete cascade,
  accessToken text,
  refreshToken text,
  idToken text,
  accessTokenExpiresAt date,
  refreshTokenExpiresAt date,
  scope text,
  password text,
  createdAt date not null,
  updatedAt date not null
);
create index if not exists idx_auth_accounts_user_id on auth_accounts (userId);

create table if not exists auth_verifications (
  id text not null primary key,
  identifier text not null,
  value text not null,
  expiresAt date not null,
  createdAt date not null,
  updatedAt date not null
);
create index if not exists idx_auth_verifications_identifier on auth_verifications (identifier);

create table if not exists auth_rate_limits (
  id text not null primary key,
  key text not null unique,
  count integer not null,
  lastRequest bigint not null
);
