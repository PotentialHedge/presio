// A handout's "Open in Presio" (/h/:id/open[?slide=n]): copy its deck into
// this browser as a local deck of one's own, and open it to present. Plugins
// the handout ran that aren't built in are offered through the controller's
// ?plugins= prompt, so nothing runs here unasked.

import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { fetchHandout } from "@/lib/handouts";
import { createLocalDeck } from "@/lib/deckImport";
import { sha256Hex } from "@/lib/analytics";
import { lsSetString, slideKey } from "@/lib/storage";
import { sourceOfUrl } from "@/lib/plugins/resolve";
import { formatSource } from "@shared/plugin/sources";

// One import per handout per page load (StrictMode runs the effect twice).
const imports = new Map<string, Promise<{ deckId: string; plugins: string[] }>>();

async function importHandout(id: string) {
  const handout = await fetchHandout(id);
  const res = await fetch(handout.pdfUrl);
  if (!res.ok) throw new Error("Couldn't download the deck");
  const buf = await res.arrayBuffer();
  let sha256: string | undefined;
  try {
    sha256 = await sha256Hex(buf);
  } catch {
    /* no crypto.subtle (plain http): go on without */
  }
  const deckId = await createLocalDeck({
    blob: new Blob([buf], { type: "application/pdf" }),
    sha256,
    filename: handout.filename,
    totalSlides: handout.totalSlides,
  });
  const plugins = handout.plugins.plugins
    .map((p) => {
      try {
        const source = sourceOfUrl(p.url);
        return source.kind === "builtin" ? null : formatSource(source);
      } catch {
        return null;
      }
    })
    .filter((s): s is string => !!s);
  return { deckId, plugins };
}

export default function HandoutImport() {
  const { id = "" } = useParams<{ id: string }>();
  const [params] = useSearchParams();
  const slide = Number(params.get("slide")) || 0;
  const navigate = useNavigate();
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    let pending = imports.get(id);
    if (!pending) {
      pending = importHandout(id);
      pending.catch(() => imports.delete(id));
      imports.set(id, pending);
    }
    pending.then(
      ({ deckId, plugins }) => {
        if (cancelled) return;
        if (slide >= 1) lsSetString(slideKey(deckId), String(Math.floor(slide)));
        const extra = plugins.length ? `&plugins=${encodeURIComponent(plugins.join(","))}` : "";
        navigate(`/s/${deckId}?role=controller${extra}`, { replace: true });
      },
      (e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : "Couldn't open this handout");
      }
    );
    return () => {
      cancelled = true;
    };
  }, [id, slide, navigate]);

  if (error) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-4 p-4">
        <Card className="w-full max-w-sm">
          <CardContent className="pt-6 space-y-4 text-center">
            <h2 className="text-lg font-semibold">{error}</h2>
            <Button asChild className="w-full">
              <Link to="/">Back to Home</Link>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center">
      <p className="text-muted-foreground">Opening the deck…</p>
    </div>
  );
}
