import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import fs from "fs";
import path from "path";
import request from "supertest";
import type { Server } from "socket.io";
import type { SupabaseClient, User } from "@supabase/supabase-js";

// Refusals wait out a fixed time; the tests only check that they do.
const waits: number[] = [];
vi.mock("node:timers/promises", () => ({ setTimeout: async (ms: number) => void waits.push(ms) }));

const { createApp } = await import("./app.js");
const { gitHubIdOf } = await import("./lib/github.js");
const { parseGitHubPdfLink } = await import("../shared/githubLink.js");
const { FakeSupabase } = await import("./test/fakeSupabase.js");
const { MAX_PDF_BYTES } = await import("./validation.js");

const deckV1 = fs.readFileSync(path.join(import.meta.dirname, "../example/example.pdf")); // 7 pages
const deckV2 = fs.readFileSync(path.join(import.meta.dirname, "../e2e/fixtures/links.pdf")); // 2 pages

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" }, // the form GitHub hands out
  publicKeyEncoding: { type: "spki", format: "pem" },
});

// --- A stand-in for GitHub ---

const ALICE = 101; // may read acme/private
const MALLORY = 666; // has a GitHub account, and nothing else

interface FakeRepo {
  public?: boolean;
  installed?: boolean;
  /** GitHub user id -> permission. */
  access?: Record<number, string>;
  latest?: string;
  releases?: Record<string, Record<string, Buffer>>;
  /** ref -> path -> bytes */
  files?: Record<string, Record<string, Buffer>>;
}

let repos: Record<string, FakeRepo>;
let logins: Record<number, string>;
let calls: { url: URL; authorization: string; body: unknown }[];
/** Overrides for one URL, by exact match. */
let overrides: Map<string, () => Response>;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const notFound = () => json({ message: "Not Found" }, 404);
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
const bytes = (b: Buffer) => new Response(Uint8Array.from(b));

/** A signed URL on GitHub's file host: refuses requests that still carry a token. */
const SIGNED = "https://release-assets.githubusercontent.com/signed/";

function fakeGitHub(input: string | URL, init: RequestInit = {}): Response {
  const url = new URL(input);
  const authorization = new Headers(init.headers).get("authorization") ?? "";
  calls.push({ url, authorization, body: init.body ? JSON.parse(String(init.body)) : undefined });
  const override = overrides.get(url.href);
  if (override) return override();

  if (url.href.startsWith(SIGNED)) {
    if (authorization) return json({ message: "Only one auth mechanism allowed" }, 400);
    const [name, tag, file] = JSON.parse(decodeURIComponent(url.pathname.split("/")[2])) as string[];
    return bytes(repos[name].releases![tag][file]);
  }

  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (url.hostname === "github.com") {
    const name = `${parts[0]}/${parts[1]}`;
    const repo = repos[name];
    if (!repo?.public) return new Response("Not Found", { status: 404 });
    if (parts[3] === "latest") return redirect(`https://github.com/${name}/releases/download/${repo.latest}/${parts[5]}`);
    return repo.releases?.[parts[4]]?.[parts[5]]
      ? redirect(SIGNED + encodeURIComponent(JSON.stringify([name, parts[4], parts[5]])))
      : new Response("Not Found", { status: 404 });
  }

  if (url.hostname !== "api.github.com") throw new Error(`Unexpected request to ${url.href}`);
  const token = authorization.replace("Bearer ", "");
  if (parts[0] === "user") {
    const login = logins[Number(parts[1])];
    return login ? json({ id: Number(parts[1]), login }) : notFound();
  }
  if (parts[0] === "app") {
    // Only the app's own JWT mints tokens, scoped to the repo named.
    const [head, claims, signature] = token.split(".");
    const valid = verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), createPublicKey(publicKey), Buffer.from(signature, "base64url"));
    if (!valid) return json({}, 401);
    const [only] = (JSON.parse(String(init.body)) as { repositories: string[] }).repositories;
    return json({ token: `installation:${parts[2]}/${only}` }, 201);
  }
  const name = `${parts[1]}/${parts[2]}`;
  const repo = repos[name];
  if (parts[3] === "installation") return repo?.installed ? json({ id: parts[1] }) : notFound();
  if (!repo || token !== `installation:${name}`) return notFound();
  if (parts[3] === "collaborators") {
    const id = Number(Object.keys(logins).find((k) => logins[Number(k)] === parts[4]));
    if (!id) return notFound();
    return json({ permission: repo.access?.[id] ?? "none", user: { id, login: parts[4] } });
  }
  if (parts[3] === "releases" && parts[4] === "assets") {
    return redirect(SIGNED + encodeURIComponent(Buffer.from(parts[5], "base64url").toString()));
  }
  if (parts[3] === "releases") {
    const tag = parts[4] === "latest" ? repo.latest : parts[5];
    const release = tag && repo.releases?.[tag];
    if (!release) return notFound();
    return json({ assets: Object.keys(release).map((file) => ({ id: Buffer.from(JSON.stringify([name, tag, file])).toString("base64url"), name: file })) });
  }
  if (parts[3] === "contents") {
    const file = repo.files?.[url.searchParams.get("ref")!]?.[parts.slice(4).join("/")];
    return file ? bytes(file) : notFound();
  }
  return notFound();
}

// --- Presio ---

/** An access token as the auth server issues it: `amr` says how one signed in. */
const accessToken = (who: string, method = "oauth") =>
  `x.${Buffer.from(JSON.stringify({ sub: who, amr: [{ method, timestamp: 1 }] })).toString("base64url")}.x`;

const users: Record<string, Partial<User>> = {
  [accessToken("alice")]: { id: "u-alice", identities: [{ provider: "github", id: String(ALICE) }] as User["identities"] },
  [accessToken("alice", "password")]: { id: "u-alice", identities: [{ provider: "github", id: String(ALICE) }] as User["identities"] },
  [accessToken("mallory")]: {
    id: "u-mallory",
    identities: [{ provider: "github", id: String(MALLORY) }] as User["identities"],
    // Users can write this themselves.
    user_metadata: { user_name: "alice", provider_id: String(ALICE), sub: String(ALICE) },
  },
  [accessToken("emma", "password")]: { id: "u-emma", identities: [{ provider: "email", id: "u-emma" }] as User["identities"] },
};

let fake: InstanceType<typeof FakeSupabase>;
let occupied: Set<string>;
let emissions: { room: string; event: string; payload: unknown }[];

const io = {
  in: (room: string) => ({ fetchSockets: async () => (occupied.has(room) ? [{}] : []) }),
  to: (room: string) => ({ emit: (event: string, payload?: unknown) => emissions.push({ room, event, payload }) }),
} as unknown as Server;

const open = (url: string, token?: string) => {
  const req = request(createApp({ supabase: fake as unknown as SupabaseClient, io })).post("/api/sessions/github");
  return (token ? req.set("Authorization", `Bearer ${token}`) : req).send({ url });
};
const alice = accessToken("alice");
const mallory = accessToken("mallory");

const PRIVATE = "https://github.com/acme/private";
const PUBLIC = "https://github.com/acme/public";
const LATEST = `${PRIVATE}/releases/latest/download/main.pdf`;

beforeEach(() => {
  process.env.GITHUB_APP_ID = "42";
  process.env.GITHUB_APP_PRIVATE_KEY = Buffer.from(privateKey).toString("base64");
  waits.length = 0;
  calls = [];
  overrides = new Map();
  occupied = new Set();
  emissions = [];
  logins = { [ALICE]: "alice", [MALLORY]: "mallory" };
  const releases = { v1: { "main.pdf": deckV1 }, v2: { "main.pdf": deckV2 } };
  repos = {
    "acme/private": {
      installed: true,
      access: { [ALICE]: "read" },
      latest: "v2",
      releases,
      files: { main: { "decks/a b.pdf": deckV1 }, "feature/x": { "decks/main.pdf": deckV2 }, "0a1b2c3": { "main.pdf": deckV1 } },
    },
    "acme/uninstalled": { access: { [ALICE]: "admin" }, latest: "v1", releases },
    "acme/public": { public: true, latest: "v2", releases },
  };
  fake = new FakeSupabase();
  fake.auth.getUser = (async (token: string) =>
    users[token] ? { data: { user: users[token] }, error: null } : { data: { user: null }, error: { message: "invalid" } }) as never;
  vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => fakeGitHub(input, init));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.GITHUB_APP_ID;
  delete process.env.GITHUB_APP_PRIVATE_KEY;
});

const readRepo = () => calls.filter((c) => /\/(releases|contents)(\/|$)/.test(c.url.pathname) && c.url.hostname === "api.github.com");

describe("a private repository, for someone who can read it", () => {
  const cases: [string, string, Buffer, number][] = [
    ["the newest release", LATEST, deckV2, 2],
    ["a fixed release", `${PRIVATE}/releases/download/v1/main.pdf`, deckV1, 7],
    ["a file on a branch", `${PRIVATE}/blob/main/decks/a%20b.pdf`, deckV1, 7],
    ["a file on a branch with a slash", `${PRIVATE}/blob/feature/x/decks/main.pdf`, deckV2, 2],
    ["a file at a commit", `${PRIVATE}/blob/0a1b2c3/main.pdf`, deckV1, 7],
  ];
  it.each(cases)("opens %s", async (_name, url, pdf, totalSlides) => {
    const res = await open(url, alice);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.totalSlides).toBe(totalSlides);
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ user_id: "u-alice", local: false, total_slides: totalSlides });
    expect(fake.uploaded.get(`${res.body.id}.pdf`)?.equals(pdf)).toBe(true);
  });

  it.each(["read", "write", "admin"])("accepts %s access", async (permission) => {
    repos["acme/private"].access = { [ALICE]: permission };
    expect((await open(LATEST, alice)).status).toBe(200);
  });

  it("hands viewers our copy, and nothing of GitHub's", async () => {
    const { body } = await open(LATEST, alice);
    const app = createApp({ supabase: fake as unknown as SupabaseClient, io });
    const res = await request(app).get(`/api/sessions/${body.id}`);
    expect(res.body.pdfUrl).toBe(`https://storage.test/${body.id}.pdf`);
    expect(res.body.external).toBe(false);
    expect(JSON.stringify([body, res.body])).not.toMatch(/github|installation:|acme/i);
  });

  it("asks for a token that can only read this one repository", async () => {
    await open(LATEST, alice);
    expect(calls.find((c) => c.url.pathname.endsWith("/access_tokens"))?.body).toEqual({
      repositories: ["private"],
      permissions: { contents: "read", metadata: "read" },
    });
  });

  it("says so when the release or file isn't there", async () => {
    for (const url of [`${PRIVATE}/releases/download/v9/main.pdf`, `${PRIVATE}/releases/latest/download/nope.pdf`, `${PRIVATE}/blob/main/nope.pdf`]) {
      const res = await open(url, alice);
      expect(res.status, url).toBe(404);
      expect(res.body.error).toMatch(/no such PDF in that repository/);
    }
  });

  it("accepts the app key as PEM, with escaped newlines", async () => {
    process.env.GITHUB_APP_PRIVATE_KEY = privateKey.replace(/\n/g, "\\n");
    expect((await open(LATEST, alice)).status).toBe(200);
  });
});

describe("a private repository, for someone who can't read it", () => {
  const links = [LATEST, `${PRIVATE}/releases/download/v1/main.pdf`, `${PRIVATE}/blob/main/decks/a%20b.pdf`];

  it.each(links)("refuses %s without reading the repository", async (url) => {
    const res = await open(url, mallory);
    expect(res.status).toBe(404);
    expect(readRepo()).toEqual([]);
    expect(fake.rows).toHaveLength(0);
    expect(fake.uploaded.size).toBe(0);
  });

  it("answers the same, after the same wait, whether or not the repository exists", async () => {
    const refusals = [];
    for (const [url, token] of [
      [LATEST, mallory], // exists, no access
      [`${PRIVATE}/releases/download/v9/main.pdf`, mallory], // and no such release either
      ["https://github.com/acme/uninstalled/releases/latest/download/main.pdf", alice],
      ["https://github.com/acme/imaginary/releases/latest/download/main.pdf", mallory],
      ["https://github.com/acme/imaginary/blob/main/main.pdf", mallory],
    ]) {
      const res = await open(url, token);
      refusals.push({ status: res.status, body: res.body });
    }
    for (const r of refusals) expect(r).toEqual(refusals[0]);
    expect(refusals[0].status).toBe(404);
    expect(waits).toHaveLength(refusals.length);
    for (const ms of waits) expect(ms).toBeGreaterThan(1_500);
  });

  it("sends someone without a GitHub login to sign in, whether or not the repository exists", async () => {
    const emma = accessToken("emma", "password");
    const real = await open(LATEST, emma);
    const imaginary = await open("https://github.com/acme/imaginary/releases/latest/download/main.pdf", emma);
    expect(real.status).toBe(403);
    expect(real.body.code).toBe("github_sign_in");
    expect(imaginary.body).toEqual(real.body);
    expect(calls.every((c) => c.url.hostname === "github.com")).toBe(true);
  });

  it("doesn't take a password login's word for its linked GitHub account", async () => {
    const res = await open(LATEST, accessToken("alice", "password"));
    expect(res.body.code).toBe("github_sign_in");
    expect(fake.rows).toHaveLength(0);
  });

  it("wants a sign-in, before asking GitHub anything", async () => {
    for (const token of [undefined, "forged"]) {
      const res = await open(LATEST, token);
      expect(res.status).toBe(401);
      expect(res.body.code).toBe("sign_in");
    }
    expect(calls).toEqual([]);
  });

  it("refuses when the login changed hands between the two checks", async () => {
    // Mallory's id resolves to a login that GitHub by then gives to Alice.
    overrides.set(`https://api.github.com/user/${MALLORY}`, () => json({ id: MALLORY, login: "alice" }));
    const res = await open(LATEST, mallory);
    expect(res.status).toBe(404);
    expect(readRepo()).toEqual([]);
  });

  it("fails closed on answers it doesn't recognize", async () => {
    const permission = "https://api.github.com/repos/acme/private/collaborators/alice/permission";
    const strange = [
      () => json({}),
      () => json({ permission: "read" }), // about nobody
      () => json({ permission: "something-new", user: { id: ALICE } }),
      () => json({ message: "Forbidden" }, 403),
      () => redirect("https://api.github.com/repositories/1/collaborators/alice/permission"),
    ];
    for (const answer of strange) {
      overrides.set(permission, answer);
      expect((await open(LATEST, alice)).status).toBe(404);
    }
    overrides.set(permission, () => json({}, 500));
    expect((await open(LATEST, alice)).status).toBe(502);
    overrides.set(permission, () => { throw new TypeError("fetch failed"); });
    expect((await open(LATEST, alice)).status).toBe(502);
    expect(readRepo()).toEqual([]);
  });

  it("checks again every time, also for a presentation already open", async () => {
    const { body } = await open(LATEST, alice);
    repos["acme/private"].access = {};
    const res = await open(LATEST, alice);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain(body.controllerToken);
  });

  it("doesn't hand one account the other's presentation of the same link", async () => {
    const first = await open(LATEST, alice);
    repos["acme/private"].access = { [ALICE]: "read", [MALLORY]: "read" };
    const second = await open(LATEST, mallory);
    expect(second.status).toBe(200);
    expect(second.body.id).not.toBe(first.body.id);
  });
});

describe("a public repository", () => {
  it.each([
    [`${PUBLIC}/releases/latest/download/main.pdf`, 2],
    [`${PUBLIC}/releases/download/v1/main.pdf`, 7],
  ])("opens %s for any account, without credentials or the app", async (url, totalSlides) => {
    delete process.env.GITHUB_APP_ID;
    const res = await open(url, accessToken("emma", "password"));
    expect(res.status).toBe(200);
    expect(res.body.totalSlides).toBe(totalSlides);
    expect(calls.every((c) => !c.authorization && c.url.hostname !== "api.github.com")).toBe(true);
  });

  it("doesn't mistake a web page for the PDF", async () => {
    overrides.set(LATEST, () => new Response("<html>Sign in to GitHub</html>"));
    expect((await open(LATEST, alice)).body.totalSlides).toBe(2);
  });
});

describe("downloading", () => {
  it("never follows a redirect off GitHub", async () => {
    for (const target of ["https://evil.test/x.pdf", "http://169.254.169.254/", "https://githubusercontent.com.evil.test/x.pdf"]) {
      calls = [];
      overrides.set(LATEST, () => redirect(target));
      delete process.env.GITHUB_APP_ID;
      expect((await open(LATEST, alice)).status).toBe(502);
      expect(calls).toHaveLength(1);
    }
  });

  it("stops at the size limit", async () => {
    let sent = 0;
    const chunk = new Uint8Array(4 * 1024 * 1024);
    overrides.set(`${PUBLIC}/releases/download/v1/main.pdf`, () =>
      new Response(new ReadableStream({ pull: (c) => { sent += chunk.length; c.enqueue(chunk); } })));
    const res = await open(`${PUBLIC}/releases/download/v1/main.pdf`, alice);
    expect(res.status).toBe(413);
    expect(sent).toBeLessThan(MAX_PDF_BYTES + 3 * chunk.length);
  });

  it("422s when the file isn't a PDF", async () => {
    repos["acme/private"].files!.main["fake.pdf"] = Buffer.from("version https://git-lfs.github.com/spec/v1");
    expect((await open(`${PRIVATE}/blob/main/fake.pdf`, alice)).status).toBe(422);
  });
});

describe("opening the same link again", () => {
  it("brings the presentation up to date under the same code, live", async () => {
    repos["acme/private"].latest = "v1";
    const first = await open(LATEST, alice);
    fake.rows[0].current_slide = 5;
    occupied.add(first.body.id);

    repos["acme/private"].latest = "v2";
    const second = await open(LATEST, alice);
    expect(second.body).toMatchObject({ id: first.body.id, controllerToken: first.body.controllerToken, totalSlides: 2, continued: true, reset: true });
    expect(fake.rows).toHaveLength(1);
    expect(fake.rows[0]).toMatchObject({ total_slides: 2, current_slide: 2 }); // clamped
    expect(fake.uploaded.get(`${first.body.id}.pdf`)?.equals(deckV2)).toBe(true);
    expect(emissions).toEqual([{ room: first.body.id, event: "deck_updated", payload: { filename: "main", totalSlides: 2 } }]);
  });

  it("disturbs nobody when nothing changed, and keeps notes edited since", async () => {
    const { body } = await open(LATEST, alice);
    fake.rows[0].current_slide = 2;
    occupied.add(body.id);
    const edited = Buffer.from("the same deck, with notes");
    fake.uploaded.set(`${body.id}.pdf`, edited);

    expect((await open(LATEST, alice)).body).toMatchObject({ id: body.id, reset: false });
    expect(fake.uploaded.get(`${body.id}.pdf`)).toBe(edited);
    expect(fake.rows[0].current_slide).toBe(2);
    expect(emissions).toEqual([]);
  });

  it("starts from the first slide when nobody is there", async () => {
    await open(LATEST, alice);
    fake.rows[0].current_slide = 2;
    await open(LATEST, alice);
    expect(fake.rows[0].current_slide).toBe(1);
  });

  it("works at the presentation cap, which still holds for other links", async () => {
    await open(LATEST, alice);
    for (const id of ["S2", "S3"]) {
      fake.seed({ id, user_id: "u-alice", local: false, expires_at: new Date(Date.now() + 1e6).toISOString() });
    }
    expect((await open(LATEST, alice)).status).toBe(200);
    const other = await open(`${PRIVATE}/releases/download/v1/main.pdf`, alice);
    expect(other.status).toBe(403);
    expect(other.body.code).toBe("cap_reached");
  });

  it("starts anew once the presentation's deck was replaced by another", async () => {
    const { body } = await open(LATEST, alice);
    const app = createApp({ supabase: fake as unknown as SupabaseClient, io });
    const replaced = await request(app)
      .post(`/api/sessions/${body.id}/pdf`)
      .set("x-controller-token", body.controllerToken)
      .field("filename", "main.pdf")
      .attach("pdf", deckV1, { filename: "main.pdf", contentType: "application/pdf" });
    expect(replaced.status).toBe(200);
    expect((await open(LATEST, alice)).body.id).not.toBe(body.id);
    expect(fake.uploaded.get(`${body.id}.pdf`)?.equals(deckV1)).toBe(true);
  });
});

describe("without the GitHub App", () => {
  it("says so for a file, and treats a private release like a missing one", async () => {
    process.env.GITHUB_APP_PRIVATE_KEY = "not a key";
    const file = await open(`${PRIVATE}/blob/main/main.pdf`, alice);
    expect(file.status).toBe(404);
    expect(file.body.code).toBe("not_configured");
    expect((await open(LATEST, alice)).status).toBe(404);
  });
});

describe("gitHubIdOf", () => {
  const user = (identities: { provider: string; id: string }[]) => ({ identities }) as User;
  it("wants exactly one GitHub identity", () => {
    expect(gitHubIdOf(user([{ provider: "github", id: "7" }]), alice)).toBe("7");
    expect(gitHubIdOf(user([{ provider: "github", id: "7" }, { provider: "github", id: "8" }]), alice)).toBeNull();
    expect(gitHubIdOf(user([{ provider: "gitlab", id: "7" }]), alice)).toBeNull();
    expect(gitHubIdOf(user([{ provider: "github", id: "../orgs" }]), alice)).toBeNull();
    expect(gitHubIdOf({} as User, alice)).toBeNull();
  });
});

describe("parseGitHubPdfLink", () => {
  it("reads tags and refs with slashes", () => {
    expect(parseGitHubPdfLink(`${PRIVATE}/releases/download/decks%2F1.0/main.pdf`)).toMatchObject({ kind: "release", tag: "decks/1.0", file: "main.pdf" });
    expect(parseGitHubPdfLink(`${PRIVATE}/blob/a/b/c.pdf?raw=true#page=2`)).toMatchObject({ kind: "file", refAndPath: ["a", "b", "c.pdf"], url: `${PRIVATE}/blob/a/b/c.pdf` });
  });

  it("is null for anything else", () => {
    for (const url of [
      "not a url",
      "http://github.com/o/r/blob/main/a.pdf",
      "https://github.com.evil.test/o/r/blob/main/a.pdf",
      "https://github.com:8443/o/r/blob/main/a.pdf",
      "https://github.com/o/r/blob/main/a.txt",
      "https://github.com/o/r/blob/a.pdf",
      "https://github.com/o/r/releases/tag/v1.pdf",
      "https://github.com/o/r/releases/latest/a.pdf",
      "https://github.com/o/r/blob/main/x%2F..%2F..%2Fa.pdf",
      "https://github.com/o/r%3Fx/blob/main/a.pdf",
      "https://github.com/%ff/r/blob/main/a.pdf",
    ]) {
      expect(parseGitHubPdfLink(url), url).toBeNull();
    }
  });
});
