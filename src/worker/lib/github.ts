/**
 * Product photos are stored in a public GitHub repository; the database keeps only the part of their links
 * after the fixed PHOTO_BASE_URL (src/shared/photos.ts). See docs/IMAGES.md for setup and limits.
 *
 * Uploads go through the Worker (the token never reaches the browser) with GitHub's Contents API:
 * one commit per file. The photo is then shown straight from raw.githubusercontent.com, so viewing
 * photos costs neither database reads nor Worker requests.
 *
 * Config: the repository and branch are fixed in code (PHOTO_REPO in src/shared/photos.ts). GITHUB_TOKEN (secret:
 * fine-grained token, "Contents: read and write" on that one repo), GITHUB_API_URL (default https://api.github.com).
 */
import { PHOTO_REPO } from "../../shared/photos";
import { AppError } from "./errors";

export interface GithubEnv {
  GITHUB_TOKEN?: string;
  GITHUB_API_URL?: string;
}

interface GithubConfig {
  token: string;
  owner: string;
  repo: string;
  branch: string;
  api: string;
}

export interface GithubFile {
  /** Path inside the repository, e.g. products/12/m1abc-x9k2.webp */
  path: string;
  /** Blob sha GitHub returned; needed to delete the file later. */
  sha: string;
  /** Public link (the database stores only its part after PHOTO_BASE_URL). */
  url: string;
}

const PATH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,250}$/;
export function githubConfig(env: GithubEnv): GithubConfig | null {
  const token = env.GITHUB_TOKEN?.trim();
  if (!token) return null;
  const { owner, repo, branch } = PHOTO_REPO;
  return { token, owner, repo, branch, api: (env.GITHUB_API_URL?.trim() || "https://api.github.com").replace(/\/+$/, "") };
}

function requireConfig(env: GithubEnv): GithubConfig {
  const cfg = githubConfig(env);
  if (!cfg) throw new AppError("NOT_CONFIGURED", "Photo uploads need GitHub: set GITHUB_TOKEN (see docs/IMAGES.md)");
  return cfg;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

/** The public link for a file in the images repository. */
export function rawUrl(cfg: Pick<GithubConfig, "owner" | "repo" | "branch">, path: string) {
  return `https://raw.githubusercontent.com/${cfg.owner}/${cfg.repo}/${encodePath(cfg.branch)}/${encodePath(path)}`;
}

function checkPath(path: string) {
  if (!PATH.test(path) || path.includes("..") || path.includes("//")) throw new AppError("VALIDATION_ERROR", "Invalid file path");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * One Contents API call. Retries twice when another upload committed to the branch at the same moment
 * (409, or 422 "sha wasn't supplied/does not match"), which happens when several photos are saved together.
 * Error messages never contain the token or GitHub's response body.
 */
async function call(cfg: GithubConfig, method: "PUT" | "DELETE", path: string, body: Record<string, unknown>): Promise<{ status: number; json: any }> {
  const url = `${cfg.api}/repos/${cfg.owner}/${cfg.repo}/contents/${encodePath(path)}`;
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${cfg.token}`,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
          "User-Agent": "pet-store-worker",
        },
        body: JSON.stringify({ ...body, branch: cfg.branch }),
      });
    } catch {
      throw new AppError("PROVIDER_ERROR", "Could not reach GitHub; try again");
    }
    const json: any = await res.json().catch(() => null);
    if (res.ok) return { status: res.status, json };
    const conflict = res.status === 409 || (res.status === 422 && /sha/i.test(String(json?.message ?? "")));
    if (conflict && attempt < 2) {
      await sleep(400 * (attempt + 1));
      continue;
    }
    if (res.status === 404 && method === "DELETE") return { status: 404, json };
    if (res.status === 401) throw new AppError("NOT_CONFIGURED", "GitHub rejected the token (expired or revoked?): update GITHUB_TOKEN");
    if (res.status === 404) throw new AppError("NOT_CONFIGURED", "GitHub repository or branch not found, or the token cannot write to it: check PHOTO_REPO in src/shared/photos.ts and the token's repository access");
    if (res.status === 403 || res.status === 429) {
      const limited = res.headers.get("retry-after") || res.headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(String(json?.message ?? ""));
      if (limited) throw new AppError("RATE_LIMITED", "GitHub upload limit reached (about 500 files an hour); try again in a few minutes");
      throw new AppError("NOT_CONFIGURED", "The GitHub token cannot write to the images repository: give it \"Contents: Read and write\"");
    }
    if (res.status === 422 && method === "PUT") throw new AppError("CONFLICT", "A file with this name already exists in the images repository");
    throw new AppError("PROVIDER_ERROR", `GitHub upload failed (HTTP ${res.status})`);
  }
}

/** Uploads a new file. Never overwrites: keys are unique (time + random suffix), so a link never changes picture. */
export async function putGithubFile(env: GithubEnv, path: string, data: Uint8Array, message: string): Promise<GithubFile> {
  const cfg = requireConfig(env);
  checkPath(path);
  const { json } = await call(cfg, "PUT", path, { message, content: base64(data) });
  const sha = String(json?.content?.sha ?? "");
  if (!sha) throw new AppError("PROVIDER_ERROR", "GitHub did not confirm the upload");
  return { path, sha, url: rawUrl(cfg, path) };
}

/** Reads a file's bytes through the API (works for public and private repositories). */
export async function getGithubFile(env: GithubEnv, path: string): Promise<Uint8Array> {
  const cfg = requireConfig(env);
  checkPath(path);
  let res: Response;
  try {
    res = await fetch(`${cfg.api}/repos/${cfg.owner}/${cfg.repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(cfg.branch)}`, {
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github.raw", "User-Agent": "pet-store-worker" },
    });
  } catch {
    throw new AppError("PROVIDER_ERROR", "Could not reach GitHub; try again");
  }
  if (res.ok) return new Uint8Array(await res.arrayBuffer());
  if (res.status === 401) throw new AppError("NOT_CONFIGURED", "GitHub rejected the token (expired or revoked?): update GITHUB_TOKEN");
  if (res.status === 404) throw new AppError("NOT_FOUND", "File not found in the GitHub repository");
  if (res.status === 403 || res.status === 429) throw new AppError("RATE_LIMITED", "GitHub read limit reached; try again in a few minutes");
  throw new AppError("PROVIDER_ERROR", `GitHub read failed (HTTP ${res.status})`);
}

/** Deletes a file; a file that is already gone counts as deleted. */
export async function deleteGithubFile(env: GithubEnv, path: string, sha: string, message: string): Promise<void> {
  const cfg = requireConfig(env);
  checkPath(path);
  await call(cfg, "DELETE", path, { message, sha });
}

// ── Several files in one commit (Git Data API) ──
// A product's new photos are sent one request each as blobs (file contents with no commit, so the repository
// does not change yet; one small request each keeps the Worker's CPU time low), then commitGithubFiles adds them
// all in a single commit. The blob sha is the same sha the Contents API reports for the file, so deleteGithubFile
// works on these files too.

const SHA = /^[0-9a-f]{40}$/;

async function gitApi(cfg: GithubConfig, method: "GET" | "POST" | "PATCH", path: string, body?: unknown): Promise<{ status: number; ok: boolean; json: any }> {
  let res: Response;
  try {
    res = await fetch(`${cfg.api}/repos/${cfg.owner}/${cfg.repo}/git/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "pet-store-worker",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new AppError("PROVIDER_ERROR", "Could not reach GitHub; try again");
  }
  const json: any = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, json };
}

/** The error for a failed Git Data API call. Never contains the token or GitHub's response body. */
function gitError(r: { status: number; json: any }, headers?: Headers): AppError {
  if (r.status === 401) return new AppError("NOT_CONFIGURED", "GitHub rejected the token (expired or revoked?): update GITHUB_TOKEN");
  if (r.status === 404) return new AppError("NOT_CONFIGURED", "GitHub repository or branch not found, or the token cannot write to it: check PHOTO_REPO in src/shared/photos.ts and the token's repository access");
  if (r.status === 403 || r.status === 429) {
    const limited = headers?.get("retry-after") || /rate limit/i.test(String(r.json?.message ?? ""));
    return limited || r.status === 429
      ? new AppError("RATE_LIMITED", "GitHub upload limit reached; try again in a few minutes")
      : new AppError("NOT_CONFIGURED", "The GitHub token cannot write to the images repository: give it \"Contents: Read and write\"");
  }
  return new AppError("PROVIDER_ERROR", `GitHub upload failed (HTTP ${r.status})`);
}

/** Stores a file's contents in the repository as a blob (no commit yet) and returns its sha. */
export async function putGithubBlob(env: GithubEnv, data: Uint8Array): Promise<string> {
  const cfg = requireConfig(env);
  const r = await gitApi(cfg, "POST", "blobs", { content: base64(data), encoding: "base64" });
  const sha = String(r.json?.sha ?? "");
  if (!r.ok || !SHA.test(sha)) throw r.ok ? new AppError("PROVIDER_ERROR", "GitHub did not confirm the upload") : gitError(r);
  return sha;
}

/**
 * One commit on the branch that adds files from blobs (sha) or deletes them (sha null). Retries twice when another
 * upload moved the branch meanwhile. 5 requests, whatever the number of files.
 */
export async function commitGithubFiles(env: GithubEnv, files: { path: string; sha: string | null }[], message: string): Promise<void> {
  const cfg = requireConfig(env);
  if (!files.length) return;
  for (const f of files) {
    checkPath(f.path);
    if (f.sha !== null && !SHA.test(f.sha)) throw new AppError("VALIDATION_ERROR", "Invalid file reference");
  }
  const branch = encodePath(cfg.branch);
  for (let attempt = 0; ; attempt++) {
    const ref = await gitApi(cfg, "GET", `ref/heads/${branch}`);
    if (!ref.ok) throw gitError(ref);
    const parent = String(ref.json?.object?.sha ?? "");
    const head = await gitApi(cfg, "GET", `commits/${parent}`);
    if (!head.ok) throw gitError(head);
    const tree = await gitApi(cfg, "POST", "trees", { base_tree: head.json?.tree?.sha, tree: files.map((f) => ({ path: f.path, mode: "100644", type: "blob", sha: f.sha })) });
    if (!tree.ok) throw gitError(tree);
    const commit = await gitApi(cfg, "POST", "commits", { message, tree: tree.json?.sha, parents: [parent] });
    if (!commit.ok) throw gitError(commit);
    const moved = await gitApi(cfg, "PATCH", `refs/heads/${branch}`, { sha: commit.json?.sha, force: false });
    if (moved.ok) return;
    // 422 "Update is not a fast forward": someone else committed in between. Build the commit again on top.
    if ((moved.status === 422 || moved.status === 409) && attempt < 2) {
      await sleep(400 * (attempt + 1));
      continue;
    }
    throw gitError(moved);
  }
}

/** Standard base64 (what the Contents API expects), built in 32 KB chunks so big files do not overflow the call stack. */
function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
