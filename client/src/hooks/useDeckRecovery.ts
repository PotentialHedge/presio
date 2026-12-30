import { useEffect } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { onDeckLoadFailure } from "@/lib/pdf";
import { useLatestRef } from "@/hooks/useLatestRef";

const RETRY_MS = [0, 5_000, 10_000, 20_000, 30_000];

/**
 * Reopens a deck that stopped loading partway: slides load as they're shown,
 * so when a part of the file can't be fetched (it was replaced, or the network
 * was gone for longer than the retries), every slide not seen yet stays blank.
 *
 * `reopen` puts a fresh document in place, or returns without one when there's
 * none to be had (the presentation ended). When it throws it's tried again,
 * until the document changes; `isCurrent` turns false once it has.
 */
export function useDeckRecovery(pdf: PDFDocumentProxy | null, reopen: (isCurrent: () => boolean) => Promise<void>) {
  const reopenRef = useLatestRef(reopen);
  useEffect(() => {
    if (!pdf) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = (n: number) => {
      timer = setTimeout(() => {
        reopenRef.current(() => current).catch(() => {
          if (current) attempt(n + 1);
        });
      }, RETRY_MS[Math.min(n, RETRY_MS.length - 1)]);
    };
    const stop = onDeckLoadFailure(pdf, () => attempt(0));
    return () => {
      current = false;
      clearTimeout(timer);
      stop();
    };
  }, [pdf, reopenRef]);
}
