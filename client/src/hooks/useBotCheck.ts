import { useCallback, useEffect, useRef } from "react";
import { turnstileSiteKey } from "@/lib/authMode";

// Cloudflare Turnstile, on servers that ask for it: usually invisible, and a
// checkbox when it has doubts.

interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  execute(widget: string): void;
  reset(widget: string): void;
  remove(widget: string): void;
}

const SCRIPT = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const FAILED = "The check against bots didn't load. A content blocker may be stopping it.";

let loading: Promise<Turnstile> | null = null;
const load = (): Promise<Turnstile> =>
  (loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = SCRIPT;
    script.async = true;
    script.onload = () => resolve((window as unknown as { turnstile: Turnstile }).turnstile);
    script.onerror = () => {
      loading = null; // Try again next time.
      script.remove();
      reject(new Error(FAILED));
    };
    document.head.appendChild(script);
  }));

/**
 * Put `ref` on an element where the check may show itself. `check` runs it and
 * resolves to a token, good for one request, or undefined where the server
 * doesn't ask for one.
 */
export function useBotCheck() {
  const ref = useRef<HTMLDivElement>(null);
  const widget = useRef<Promise<{ turnstile: Turnstile; id: string }> | null>(null);
  const pending = useRef<{ resolve: (token: string) => void; reject: (e: Error) => void } | null>(null);

  const start = useCallback(() => {
    widget.current ??= load().then((turnstile) => {
      if (!ref.current) throw new Error(FAILED);
      const id = turnstile.render(ref.current, {
        sitekey: turnstileSiteKey,
        execution: "execute",
        appearance: "interaction-only",
        callback: (token: string) => pending.current?.resolve(token),
        "error-callback": () => pending.current?.reject(new Error("The check against bots failed. Try again.")),
      });
      return { turnstile, id };
    });
    widget.current.catch(() => { widget.current = null; });
    return widget.current;
  }, []);

  useEffect(() => {
    if (!turnstileSiteKey) return;
    // Ahead of the first use; a failure is reported by check().
    start().catch(() => {});
    return () => {
      widget.current?.then(({ turnstile, id }) => turnstile.remove(id)).catch(() => {});
      widget.current = null;
    };
  }, [start]);

  const check = useCallback(async (): Promise<string | undefined> => {
    if (!turnstileSiteKey) return undefined;
    const { turnstile, id } = await start();
    return new Promise((resolve, reject) => {
      pending.current = { resolve, reject };
      turnstile.reset(id);
      turnstile.execute(id);
    });
  }, [start]);

  return { ref, check };
}
