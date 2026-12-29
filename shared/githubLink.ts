// GitHub links to a PDF: the ones /present?from= opens through the server when
// the browser can't fetch them itself (a release asset, which GitHub serves
// without CORS headers, or anything in a private repository). The client reads
// a link to decide where to send it, the server to decide what to fetch.

interface Repo {
  owner: string;
  repo: string;
  /** The PDF's file name, ".pdf" included. */
  file: string;
  /** The same link without query, fragment or alternate spelling. */
  url: string;
}

export type GitHubPdfLink =
  | (Repo & {
      kind: "release";
      /** null for the newest release (/releases/latest/download/…). */
      tag: string | null;
    })
  | (Repo & {
      kind: "file";
      /** `<ref>/<path>`, split at "/". A ref may contain slashes itself, so
       *  where it ends is only known by asking GitHub. */
      refAndPath: string[];
    });

const encodePath = (parts: string[]) => parts.map(encodeURIComponent).join("/");

/**
 * What a github.com link to a PDF points at, or null when it isn't one:
 *
 *   /<owner>/<repo>/releases/latest/download/<file>.pdf
 *   /<owner>/<repo>/releases/download/<tag>/<file>.pdf
 *   /<owner>/<repo>/blob/<ref>/<path>.pdf   (or /raw/)
 */
export function parseGitHubPdfLink(raw: string): GitHubPdfLink | null {
  let parts: string[];
  try {
    const url = new URL(raw.trim());
    if (url.origin !== "https://github.com" && url.origin !== "https://www.github.com") return null;
    // Decoded, then split again: GitHub writes a slash in a tag as %2F.
    parts = url.pathname.split("/").map(decodeURIComponent).join("/").split("/").filter(Boolean);
  } catch {
    return null;
  }
  // These end up in API paths, where a dot segment would climb out of the repo.
  if (parts.some((p) => p === "." || p === "..")) return null;

  const [owner, repo, area, ...rest] = parts;
  const file = parts[parts.length - 1];
  if (!owner || !repo || !/^[\w-]+$/.test(owner) || !/^[\w.-]+$/.test(repo)) return null;
  if (!/.\.pdf$/i.test(file)) return null;
  const base = `https://github.com/${owner}/${repo}`;

  if (area === "releases") {
    if (rest[0] === "latest" && rest[1] === "download" && rest.length === 3) {
      return { kind: "release", owner, repo, tag: null, file, url: `${base}/releases/latest/download/${encodeURIComponent(file)}` };
    }
    if (rest[0] === "download" && rest.length >= 3) {
      const tag = rest.slice(1, -1).join("/");
      return { kind: "release", owner, repo, tag, file, url: `${base}/releases/download/${encodePath([tag, file])}` };
    }
    return null;
  }
  if ((area === "blob" || area === "raw") && rest.length >= 2) {
    return { kind: "file", owner, repo, refAndPath: rest, file, url: `${base}/blob/${encodePath(rest)}` };
  }
  return null;
}
