// A PluginHost for a handout (/h/:id): one person paging through a deck on
// their own. It runs the plugins the handout was shared with, as an audience
// device does — their viewer-side surfaces, never the presenter's — but with
// `session.solo`: there's no presenter and no transport, so nothing arrives
// from anyone else, and plugins that would follow a presenter (media) drive
// themselves instead.

import { useEffect, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { PluginHost, type PluginContext } from "./host";
import type { LoadedPlugin } from "./manifest";
import type { PluginHostState } from "./usePluginHost";
import { loadPlugin, sourceOfUrl } from "./resolve";
import { useAttachmentReader, useBytesReader, usePagesReader } from "./deckReaders";
import { useResolvedTheme } from "@/hooks/useResolvedTheme";
import { resolvePluginSettings } from "@/lib/settings";
import type { HandoutPlugins } from "@/lib/handouts";

/** Load the handout's plugins; those that fail are left out (and logged). */
async function loadHandoutPlugins(snapshot: HandoutPlugins): Promise<LoadedPlugin[]> {
  const loaded = await Promise.all(
    snapshot.plugins.map(async ({ id, url, hash }) => {
      try {
        // A built-in is part of Presio, which may have been updated since the
        // handout was made: run this Presio's. Anything else must still be
        // what the presenter shared (a GitHub plugin is pinned to a commit).
        const builtin = sourceOfUrl(url).kind === "builtin";
        const plugin = await loadPlugin(url, builtin ? {} : { expectedHash: hash });
        if (plugin.id !== id) throw new Error(`it loaded as "${plugin.id}", not "${id}"`);
        // The deck activated it where it was shared.
        return { ...plugin, manifest: { ...plugin.manifest, activation: ["always"] } } as LoadedPlugin;
      } catch (e) {
        console.warn(`Plugin ${id} not loaded:`, e);
        return null;
      }
    })
  );
  return loaded.filter((p): p is LoadedPlugin => !!p);
}

export function useHandoutHost({
  id,
  pdf,
  snapshot,
  currentSlide,
  totalSlides,
}: {
  id: string;
  pdf: PDFDocumentProxy | null;
  snapshot: HandoutPlugins | null;
  currentSlide: number;
  totalSlides: number;
}): PluginHostState {
  const theme = useResolvedTheme();
  const ctx: PluginContext = {
    role: "audience",
    theme,
    // Plugins' per-deck state (presio.storage) is kept per handout.
    session: { id: `handout:${id}`, local: true, joinUrl: null, solo: true },
    slide: { current: currentSlide, total: totalSlides },
  };
  const [host] = useState(() => new PluginHost(ctx));
  useEffect(() => {
    host.attach();
    return () => host.dispose();
  }, [host]);
  useEffect(() => {
    host.updateContext(ctx);
  });

  const readAll = useAttachmentReader(pdf);
  const readBytes = useBytesReader(pdf);
  const readPages = usePagesReader(pdf);
  useEffect(() => {
    if (pdf) host.setDeckSource(readAll, readBytes, readPages);
  }, [host, pdf, readAll, readBytes, readPages]);

  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  useEffect(() => {
    if (!snapshot) return;
    let cancelled = false;
    void loadHandoutPlugins(snapshot).then((loaded) => {
      if (cancelled) return;
      // The presenter's settings for each, as a session's viewers get them,
      // over the defaults (for a built-in that has new settings since).
      for (const p of loaded) {
        host.setPluginSettings(p.id, { ...resolvePluginSettings(p.id, p.manifest.contributes.settings), ...snapshot.settings[p.id] });
      }
      setPlugins(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [host, snapshot]);

  const runningIds = plugins.map((p) => p.id).join(",");
  useEffect(() => host.setRunning(runningIds ? runningIds.split(",") : []), [host, runningIds]);

  return { host, plugins, errors: {}, viewerErrors: {} };
}
