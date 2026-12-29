import { socket } from "@/lib/socket";
import { track } from "@/lib/analytics";

/** Socket.IO starts on HTTP and moves to a WebSocket within a second or two, when it can. */
const SETTLE_MS = 15_000;

let counted = false;

/**
 * Count, once per page load, whether this window's connection made it to a
 * WebSocket or stayed on HTTP long-polling because the network blocks them.
 * It decides whether live sessions need a fallback if they become WebSocket-only.
 */
export function trackSocketTransport(role: string): () => void {
  if (counted) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onConnect = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const transport = socket.connected ? socket.io.engine?.transport.name : undefined;
      if (counted || !transport) return;
      counted = true;
      track("socket-transport", { transport, role: role === "controller" ? "controller" : "viewer" });
    }, SETTLE_MS);
  };
  socket.on("connect", onConnect);
  if (socket.connected) onConnect();
  return () => {
    clearTimeout(timer);
    socket.off("connect", onConnect);
  };
}
