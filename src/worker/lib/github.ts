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

/** Standard base64 (what the Contents API expects), built in 32 KB chunks so big files do not overflow the call stack. */
function base64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
