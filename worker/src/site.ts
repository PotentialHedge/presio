import { env } from "cloudflare:workers";
import type { Site } from "../../server/lib/site.js";
import agents from "../../server/agent/content/AGENTS.md";
import api from "../../server/agent/content/api.md";
import check from "../../server/agent/content/check.md";
import create from "../../server/agent/content/create.md";
import glossary from "../../server/agent/content/glossary.md";
import index from "../../server/agent/content/index.md";
import llmsFull from "../../server/agent/content/llms-full.txt";
import llms from "../../server/agent/content/llms.txt";
import plugins from "../../server/agent/content/plugins.md";

const docs: Record<string, string> = {
  "AGENTS.md": agents,
  "api.md": api,
  "check.md": check,
  "create.md": create,
  "glossary.md": glossary,
  "index.md": index,
  "llms-full.txt": llmsFull,
  "llms.txt": llms,
  "plugins.md": plugins,
};

let indexHtml: string | undefined;

/** The app's files on Workers: the docs are bundled, the rest is uploaded with
 *  the Worker and served before Express (static.ts), hence no mount(). */
export const workerSite: Site = {
  doc(name) {
    const text = docs[name];
    if (text === undefined) throw new Error(`Not bundled with the Worker: ${name}`);
    return text;
  },
  // When this version was uploaded; `wrangler dev` has no such time.
  docsUpdated: () => new Date(env.VERSION.timestamp || Date.now()).toISOString().slice(0, 10),
  async indexHtml() {
    if (indexHtml === undefined) {
      const res = await env.ASSETS.fetch("https://assets/index.html");
      if (!res.ok) throw new Error(`index.html is missing from the upload (${res.status})`);
      indexHtml = await res.text();
    }
    return indexHtml;
  },
};
