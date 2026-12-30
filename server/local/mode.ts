// PRESIO_MODE=local: a server for this machine and its network, as in
// local.docker-compose.yml. With no address configured and no accounts, it accepts
// any origin and tells the page its LAN address.
export const isLocalMode = process.env.PRESIO_MODE === "local";
