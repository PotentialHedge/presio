import { useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { CopyField } from "@/components/CopyField";
import {
  deleteHandout,
  handoutFingerprint,
  handoutPlugins,
  handoutState,
  handoutsAvailable,
  handoutUrl,
  publishHandout,
  subscribeHandouts,
} from "@/lib/handouts";
import type { Deck } from "@/lib/deck";
import type { LoadedPlugin } from "@/lib/plugins/manifest";

/**
 * The handout link on the share dialog: a copy of the deck anyone can open to
 * page through on their own, with no presenter (lib/handouts.ts). For a
 * signed-in presenter, local deck or synced: it's a separate upload, a
 * snapshot of the deck as it is now. An upload goes on with the dialog
 * closed; opening it again shows where it is.
 */
export function HandoutLinkField({
  deckId,
  deck,
  plugins,
  origin,
  loggedIn,
  onLogin,
}: {
  deckId: string;
  deck: Deck;
  /** The plugins running for the presenter: those with a viewer side run in the handout. */
  plugins: LoadedPlugin[];
  /** Where the link points when there's no viewer origin (lib/handouts.ts). */
  origin: string;
  loggedIn: boolean;
  onLogin: () => void;
}) {
  const state = useSyncExternalStore(subscribeHandouts, () => handoutState(deckId));
  const { record, busy, error, updated } = state;

  // Whether the deck (or its plugins) changed since the handout was made:
  // only then is there anything to update it to. Unknown counts as changed.
  const [current, setCurrent] = useState<{ for: string | undefined; fingerprint: string | null } | null>(null);
  const recordFingerprint = record?.fingerprint;
  useEffect(() => {
    if (!record) return;
    let cancelled = false;
    void deck.pdf
      .getData()
      .then((bytes) => handoutFingerprint(bytes, handoutPlugins(plugins)))
      .then((fingerprint) => {
        if (!cancelled) setCurrent({ for: recordFingerprint, fingerprint });
      });
    return () => {
      cancelled = true;
    };
  }, [deck, plugins, record, recordFingerprint]);
  const known = current && current.for === recordFingerprint;
  const changed = !!record && (!recordFingerprint || !known || current.fingerprint === null || current.fingerprint !== recordFingerprint);

  if (!handoutsAvailable) return null;

  const publish = async () => {
    const bytes = await deck.pdf.getData();
    await publishHandout(deckId, { bytes, filename: deck.filename, totalSlides: deck.totalSlides }, handoutPlugins(plugins));
  };

  const expires = record?.expiresAt ? new Date(record.expiresAt).toLocaleDateString() : "";

  return (
    <div className="space-y-1.5" data-testid="handout-link">
      {record ? (
        <>
          <CopyField label="Handout link" value={handoutUrl(record.id, origin)} />
          <p className="text-xs text-muted-foreground">
            Anyone with the link can page through these slides on their own, download the PDF or open it in their
            own Presio.{expires && ` Until ${expires}.`}
          </p>
          <div className="flex gap-2 items-center flex-wrap">
            {(changed || busy === "publish") && (
              <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void publish()} data-testid="handout-update">
                {busy === "publish" ? "Updating…" : "Update to this version"}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => void deleteHandout(deckId)}>
              {busy === "delete" ? "Deleting…" : "Delete link"}
            </Button>
            {updated && !busy && <span className="text-xs text-muted-foreground">Updated</span>}
            {!changed && !busy && !updated && known && (
              <span className="text-xs text-muted-foreground">Up to date with this version</span>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Handout link</p>
          <p className="text-xs text-muted-foreground">
            A link for anyone to page through these slides on their own — no presenter needed. It uploads a copy of
            this version of the deck, kept for 30 days.
          </p>
          {!loggedIn ? (
            <Button size="sm" variant="outline" onClick={onLogin}>
              Log in to create a handout link
            </Button>
          ) : (
            <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void publish()} data-testid="handout-create">
              {busy ? "Creating…" : "Create handout link"}
            </Button>
          )}
        </>
      )}
      {busy === "publish" && (
        <p className="text-xs text-muted-foreground">Uploading — you can close this; it carries on in the background.</p>
      )}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
