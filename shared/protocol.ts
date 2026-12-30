/**
 * Which client and server can work together. Built into the client and reported
 * by the server (/healthz); a client whose number differs from the server's
 * needs a reload (client/src/lib/protocol.ts).
 *
 * Raise it only when tabs that are already open would stop working against the
 * new server. A release that they can live with leaves it alone: raising it
 * reloads every audience's window, which drops it out of fullscreen.
 */
export const PROTOCOL = 2;
