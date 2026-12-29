import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import { run } from "../exec.js";

/** Erreur due au projet de l'utilisateur : le message lui est montré tel quel. */
export class ProjectError extends Error {}

const GIT_ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: "0",
  // Pas de fichier local ni de protocole exotique, même par redirection ou sous-module.
  GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL ?? "https",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_LFS_SKIP_SMUDGE: "1",
};

export async function latestCommit(repoUrl: string, branch: string): Promise<string> {
  const out = await run("git", ["ls-remote", "--exit-code", "--", repoUrl, `refs/heads/${branch}`], {
    env: GIT_ENV, signal: AbortSignal.timeout(20_000),
  }).catch(() => "");
  const sha = out.split(/\s/)[0] ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new ProjectError(`Dépôt inaccessible ou branche « ${branch} » absente.`);
  return sha;
}

/** Récupère un seul commit, sans l'historique. */
export async function checkout(repoUrl: string, sha: string, folder: string, signal: AbortSignal): Promise<void> {
  await mkdir(folder, { recursive: true });
  const git = (...args: string[]) => run("git", args, { cwd: folder, env: GIT_ENV, signal });
  await git("init", "--quiet");
  await git("fetch", "--quiet", "--depth=1", "--no-tags", "--", repoUrl, sha);
  await git("-c", "advice.detachedHead=false", "checkout", "--quiet", "FETCH_HEAD");
}

/** Dossier de l'application. Un lien symbolique ne permet pas de sortir du dépôt. */
export async function appFolder(checkoutFolder: string, rootDir: string): Promise<string> {
  const root = await realpath(checkoutFolder);
  const target = await realpath(path.resolve(root, rootDir)).catch(() => null);
  if (target === null || (target !== root && !target.startsWith(root + path.sep))) {
    throw new ProjectError(`Le dossier « ${rootDir} » n'existe pas dans le dépôt.`);
  }
  return target;
}

const isFile = async (file: string) => (await lstat(file).catch(() => null))?.isFile() ?? false;

export type Kind = "dockerfile" | "node" | "static-build" | "static";

const NODE_IMAGE = "node:22-alpine";
const NGINX_IMAGE = "nginxinc/nginx-unprivileged:1.27-alpine";
const IGNORE = ".git\nnode_modules\nDockerfile.skiff\n.env\n.env.*\n";

/** Devine le type de projet et écrit un Dockerfile si le dépôt n'en a pas. */
export async function prepare(folder: string): Promise<{ kind: Kind; dockerfile: string }> {
  if (await isFile(path.join(folder, "Dockerfile"))) return { kind: "dockerfile", dockerfile: "Dockerfile" };

  let kind: Kind;
  let content: string;
  if (await isFile(path.join(folder, "package.json"))) {
    const pkg = parsePackage(await readFile(path.join(folder, "package.json"), "utf8"));
    const install = (await isFile(path.join(folder, "package-lock.json"))) ? "npm ci" : "npm install";
    const build = pkg.build ? "RUN npm run build\n" : "";
    if (pkg.start) {
      kind = "node";
      content = `FROM ${NODE_IMAGE}
WORKDIR /app
COPY . .
RUN ${install} --no-audit --no-fund
${build}ENV NODE_ENV=production
USER node
CMD ["npm", "start"]
`;
    } else if (pkg.build) {
      kind = "static-build";
      // Les outils courants écrivent dans dist, build ou out.
      content = `FROM ${NODE_IMAGE} AS build
WORKDIR /app
COPY . .
RUN ${install} --no-audit --no-fund
${build}RUN for d in dist build out; do if [ -f "$d/index.html" ]; then mv "$d" /site; exit 0; fi; done; \\
    echo "Aucun index.html dans dist, build ou out"; exit 1

FROM ${NGINX_IMAGE}
COPY --from=build /site /usr/share/nginx/html
`;
    } else {
      throw new ProjectError("package.json doit contenir un script « start » ou « build ».");
    }
  } else if (await isFile(path.join(folder, "index.html"))) {
    kind = "static";
    content = `FROM ${NGINX_IMAGE}\nCOPY . /usr/share/nginx/html\n`;
  } else {
    throw new ProjectError("Aucun Dockerfile, package.json ou index.html à la racine de l'application.");
  }
  await writeFile(path.join(folder, "Dockerfile.skiff"), content);
  // Lu par Docker à la place de .dockerignore pour ce Dockerfile.
  await writeFile(path.join(folder, "Dockerfile.skiff.dockerignore"), IGNORE);
  return { kind, dockerfile: "Dockerfile.skiff" };
}

function parsePackage(raw: string): { start: boolean; build: boolean } {
  try {
    const scripts = (JSON.parse(raw) as { scripts?: Record<string, unknown> }).scripts ?? {};
    return { start: typeof scripts.start === "string", build: typeof scripts.build === "string" };
  } catch {
    throw new ProjectError("package.json n'est pas un fichier JSON valide.");
  }
}
