// Shape of a join code. Deliberately looser than the generator's alphabet (which
// omits I/O/0/1): it is a cheap "could this be a code?" before asking the database.
export const SESSION_ID_RE = /^[A-Z0-9]{6}$/;

/** The session a live connection is for, by the path it is opened at. */
export function livePath(pathname: string): string | null {
  const code = /^\/api\/live\/([^/]+)$/.exec(pathname)?.[1];
  return code && SESSION_ID_RE.test(code) ? code : null;
}
