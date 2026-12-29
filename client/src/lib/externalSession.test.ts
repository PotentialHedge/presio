// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock our own pdf module so loadExternalPdfMeta doesn't actually fetch/parse
// a PDF. loadPdf/destroyPdf are the seam the app loads documents through (they
// own the pdf.js loading task), so stubbing them here also keeps the pdf.js
// worker side-effect out of the test environment.
//
// We capture the URL loadPdf was asked for to assert URL normalization.
const loadPdf = vi.fn();
const destroyPdf = vi.fn();
vi.mock("@/lib/pdf", () => ({
  loadPdf: (arg: unknown) => loadPdf(arg),
  destroyPdf: (arg: unknown) => destroyPdf(arg),
}));

import { loadExternalPdfMeta, openPdfLink } from "./externalSession";
import { getSessionAuth } from "./utils";
import { takeOpenedPdf } from "./deckHandoff";

function mockPdf(numPages: number) {
  loadPdf.mockResolvedValue({ numPages });
}

describe("loadExternalPdfMeta", () => {
  beforeEach(() => {
    loadPdf.mockReset();
    destroyPdf.mockReset();
  });

  it("rewrites a github.com blob URL to raw.githubusercontent.com", async () => {
    mockPdf(5);
    const meta = await loadExternalPdfMeta(
      "https://github.com/me/repo/blob/main/slides/deck.pdf"
    );
    expect(loadPdf).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/me/repo/main/slides/deck.pdf"
    );
    expect(meta.url).toBe(
      "https://raw.githubusercontent.com/me/repo/main/slides/deck.pdf"
    );
    expect(meta.totalSlides).toBe(5);
    expect(meta.filename).toBe("deck");
    // The opened document is stashed for Presentation to adopt without re-fetching.
    expect(takeOpenedPdf(meta.url)?.totalSlides).toBe(5);
  });

  it("rewrites a github.com raw URL too", async () => {
    mockPdf(1);
    const meta = await loadExternalPdfMeta(
      "https://github.com/me/repo/raw/main/a.pdf"
    );
    expect(meta.url).toBe("https://raw.githubusercontent.com/me/repo/main/a.pdf");
  });

  it("passes non-github HTTPS URLs through unchanged", async () => {
    mockPdf(3);
    const meta = await loadExternalPdfMeta("https://example.com/files/talk.pdf");
    expect(loadPdf).toHaveBeenCalledWith("https://example.com/files/talk.pdf");
    expect(meta.url).toBe("https://example.com/files/talk.pdf");
    expect(meta.filename).toBe("talk");
  });

  it("falls back to 'Presentation' when no usable filename", async () => {
    mockPdf(2);
    const meta = await loadExternalPdfMeta("https://example.com/");
    expect(meta.filename).toBe("Presentation");
  });

  it("rejects non-https URLs", async () => {
    await expect(loadExternalPdfMeta("http://example.com/x.pdf")).rejects.toThrow(
      /https/
    );
    expect(loadPdf).not.toHaveBeenCalled();
  });

  it("rejects malformed URLs", async () => {
    await expect(loadExternalPdfMeta("not a url")).rejects.toThrow(/valid URL/);
  });

  it("throws a friendly error when the PDF fails to load", async () => {
    loadPdf.mockRejectedValue(new Error("CORS"));
    await expect(
      loadExternalPdfMeta("https://example.com/x.pdf")
    ).rejects.toThrow(/Couldn't load a PDF/);
  });
});

describe("openPdfLink", () => {
  const FILE = "https://github.com/me/repo/blob/main/deck.pdf";
  const RELEASE = "https://github.com/me/repo/releases/latest/download/deck.pdf";
  const fetchMock = vi.fn();
  const answer = (body: unknown, status = 200) =>
    fetchMock.mockResolvedValue(new Response(JSON.stringify(body), { status }));

  beforeEach(() => {
    loadPdf.mockReset();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([FILE, "https://example.com/deck.pdf"])("opens a public PDF from the browser, without a login: %s", async (link) => {
    mockPdf(5);
    answer({ id: "ABC123", controllerToken: "tok" });
    expect(await openPdfLink(link)).toEqual({ id: "ABC123", continued: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sessions/external");
    expect(init.headers).not.toHaveProperty("Authorization");
  });

  it("has the server open a file the browser can't load", async () => {
    loadPdf.mockRejectedValue(new Error("404"));
    answer({ id: "ABC123", controllerToken: "tok", continued: true, reset: true });
    expect(await openPdfLink(FILE, "jwt")).toEqual({ id: "ABC123", continued: true, reset: true });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/sessions/github");
    expect(init.headers.Authorization).toBe("Bearer jwt");
    expect(JSON.parse(init.body)).toEqual({ url: FILE });
    expect(getSessionAuth("ABC123").controllerToken).toBe("tok");
  });

  it("sends a release straight to the server: GitHub allows no browser to load one", async () => {
    answer({ id: "ABC123", controllerToken: "tok" });
    await openPdfLink(RELEASE, "jwt");
    expect(loadPdf).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0][0]).toBe("/api/sessions/github");
  });

  it("passes on what the server says would help", async () => {
    answer({ error: "Sign in to open this presentation", code: "sign_in" }, 401);
    await expect(openPdfLink(RELEASE)).rejects.toMatchObject({ message: "Sign in to open this presentation", code: "sign_in" });
  });

  it("keeps the usual error on a server without private repositories, and for other hosts", async () => {
    loadPdf.mockRejectedValue(new Error("404"));
    answer({ error: "…", code: "not_configured" }, 404);
    await expect(openPdfLink(FILE)).rejects.toThrow(/Couldn't load a PDF/);
    fetchMock.mockClear();
    await expect(openPdfLink("https://example.com/deck.pdf")).rejects.toThrow(/Couldn't load a PDF/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
