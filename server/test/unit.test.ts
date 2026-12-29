import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";
import { hmacSha256, safeEqual, Vault } from "../src/crypto.js";
import { appFolder, prepare } from "../src/drivers/source.js";
import { CommandError, run } from "../src/exec.js";
import { stripAnsi } from "../src/logs.js";
import { parseWebhook, verifySignature } from "../src/webhooks.js";

const SHA = "a".repeat(40);
const KEY = "0".repeat(64);

describe("chiffrement", () => {
  const vault = new Vault(KEY);

  it("retrouve la valeur d'origine", () => {
    expect(vault.decrypt(vault.encrypt("clé secrète é", "a"), "a")).toBe("clé secrète é");
  });
  it("donne un résultat différent à chaque fois", () => {
    expect(vault.encrypt("x", "a").equals(vault.encrypt("x", "a"))).toBe(false);
  });
  it("refuse une valeur modifiée ou déplacée", () => {
    const data = vault.encrypt("x", "projet-1");
    expect(() => vault.decrypt(data, "projet-2")).toThrow();
    data[data.length - 1]! ^= 1;
    expect(() => vault.decrypt(data, "projet-1")).toThrow();
  });
  it("compare des textes de longueurs différentes", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
});

describe("signature des webhooks", () => {
  const body = Buffer.from('{"a":1}');

  it("GitHub", () => {
    const headers = { "x-hub-signature-256": `sha256=${hmacSha256("secret", body)}` };
    expect(verifySignature(headers, body, "secret")).toBe(true);
    expect(verifySignature(headers, Buffer.from('{"a":2}'), "secret")).toBe(false);
    expect(verifySignature(headers, body, "autre")).toBe(false);
  });
  it("GitLab", () => {
    expect(verifySignature({ "x-gitlab-token": "secret" }, body, "secret")).toBe(true);
    expect(verifySignature({ "x-gitlab-token": "faux" }, body, "secret")).toBe(false);
  });
  it("refuse une demande sans signature", () => {
    expect(verifySignature({}, body, "secret")).toBe(false);
  });
});

describe("lecture des webhooks", () => {
  const pull = (action: string, from = "moi/site") => ({
    action, number: 7,
    pull_request: { title: "Titre", head: { sha: SHA, repo: { full_name: from } }, base: { repo: { full_name: "moi/site" } } },
  });
  const merge = (action: string, extra = {}) => ({
    object_attributes: { iid: 3, action, title: "Titre", source_project_id: 1, target_project_id: 1, last_commit: { id: SHA }, ...extra },
  });
  const github = (event: string, body: unknown) => parseWebhook({ "x-github-event": event }, body, "main");
  const gitlab = (event: string, body: unknown) => parseWebhook({ "x-gitlab-event": event }, body, "main");

  it("GitHub : un push sur la branche suivie déploie en production", () => {
    expect(github("push", { ref: "refs/heads/main", after: SHA, head_commit: { message: "Corrige\n\ndétail" } }))
      .toEqual({ type: "deploy", prNumber: null, sha: SHA, message: "Corrige" });
  });
  it("GitHub : autre branche, tag et suppression ignorés", () => {
    expect(github("push", { ref: "refs/heads/dev", after: SHA }).type).toBe("ignore");
    expect(github("push", { ref: "refs/tags/main", after: SHA }).type).toBe("ignore");
    expect(github("push", { ref: "refs/heads/main", after: "0".repeat(40), deleted: true }).type).toBe("ignore");
  });
  it("GitHub : pull request", () => {
    expect(github("pull_request", pull("synchronize"))).toMatchObject({ type: "deploy", prNumber: 7 });
    expect(github("pull_request", pull("closed"))).toEqual({ type: "close", prNumber: 7 });
    expect(github("pull_request", pull("labeled")).type).toBe("ignore");
  });
  it("le code d'un fork n'est jamais exécuté", () => {
    expect(github("pull_request", pull("opened", "inconnu/site")).type).toBe("ignore");
    expect(gitlab("Merge Request Hook", merge("open", { source_project_id: 99 })).type).toBe("ignore");
  });
  it("GitLab : push et merge request", () => {
    expect(gitlab("Push Hook", { ref: "refs/heads/main", checkout_sha: SHA, commits: [{ id: SHA, message: "Ajout" }] }))
      .toEqual({ type: "deploy", prNumber: null, sha: SHA, message: "Ajout" });
    expect(gitlab("Merge Request Hook", merge("open"))).toMatchObject({ type: "deploy", prNumber: 3 });
    expect(gitlab("Merge Request Hook", merge("merge"))).toEqual({ type: "close", prNumber: 3 });
  });
  it("GitLab : un titre modifié ne relance rien, un nouveau commit oui", () => {
    expect(gitlab("Merge Request Hook", merge("update")).type).toBe("ignore");
    expect(gitlab("Merge Request Hook", merge("update", { oldrev: SHA })).type).toBe("deploy");
  });
  it("refuse un commit qui n'en est pas un", () => {
    expect(() => github("push", { ref: "refs/heads/main", after: "--upload-pack=x" })).toThrow();
  });
});

describe("type de projet", () => {
  const folder = async (files: Record<string, string>) => {
    const dir = await mkdtemp(path.join(tmpdir(), "skiff-test-"));
    for (const [name, content] of Object.entries(files)) await writeFile(path.join(dir, name), content);
    return dir;
  };
  const pkg = (scripts: object) => JSON.stringify({ scripts });

  it.each([
    ["dockerfile", { Dockerfile: "FROM scratch", "package.json": pkg({ start: "x" }) }],
    ["node", { "package.json": pkg({ start: "node .", build: "tsc" }) }],
    ["static-build", { "package.json": pkg({ build: "vite build" }), "index.html": "" }],
    ["static", { "index.html": "" }],
  ])("reconnaît %s", async (kind, files) => {
    expect((await prepare(await folder(files as Record<string, string>))).kind).toBe(kind);
  });
  it("utilise npm ci seulement avec un fichier de verrouillage", async () => {
    const dir = await folder({ "package.json": pkg({ start: "x" }), "package-lock.json": "{}" });
    await prepare(dir);
    expect(await readFile(path.join(dir, "Dockerfile.skiff"), "utf8")).toContain("npm ci");
  });
  it("explique ce qui manque", async () => {
    await expect(prepare(await folder({}))).rejects.toThrow(/Aucun Dockerfile/);
    await expect(prepare(await folder({ "package.json": "{" }))).rejects.toThrow(/JSON valide/);
    await expect(prepare(await folder({ "package.json": pkg({}) }))).rejects.toThrow(/start/);
  });
  it("un lien symbolique ne sort pas du dépôt", async () => {
    const dir = await folder({});
    await symlink("/etc", path.join(dir, "evasion"));
    await mkdir(path.join(dir, "site"));
    await expect(appFolder(dir, "evasion")).rejects.toThrow(/n'existe pas/);
    await expect(appFolder(dir, "../..")).rejects.toThrow(/n'existe pas/);
    expect(await appFolder(dir, "site")).toMatch(/site$/);
  });
});

describe("programmes externes", () => {
  it("renvoie la sortie et transmet les lignes", async () => {
    const lines: string[] = [];
    const out = await run("sh", ["-c", "echo a; echo b >&2"], { onLine: (l) => void lines.push(l) });
    expect(out).toBe("a");
    expect(lines.sort()).toEqual(["a", "b"]);
  });
  it("un argument ne devient pas une commande", async () => {
    expect(await run("echo", ["$(id); ls"])).toBe("$(id); ls");
  });
  it("signale l'échec et l'interruption", async () => {
    await expect(run("sh", ["-c", "echo raté; exit 3"])).rejects.toThrow(CommandError);
    await expect(run("sleep", ["5"], { signal: AbortSignal.timeout(50) })).rejects.toThrow();
  });
  it("retire les couleurs du terminal", () => {
    expect(stripAnsi("\u001b[32mok\u001b[0m\r")).toBe("ok");
  });
});

describe("configuration", () => {
  const base = { DATABASE_URL: "postgres://a:b@c/d", ADMIN_TOKEN: "x".repeat(24), ENCRYPTION_KEY: KEY };
  it("valeurs par défaut", () => {
    expect(loadConfig({ ...base, REGISTRY: "" })).toMatchObject({ RUNTIME: "docker", GIT_HOSTS: ["github.com", "gitlab.com"] });
  });
  it("refuse un jeton trop court, une mauvaise clé, Kubernetes sans registre", () => {
    expect(() => loadConfig({ ...base, ADMIN_TOKEN: "court" })).toThrow();
    expect(() => loadConfig({ ...base, ENCRYPTION_KEY: "zz" })).toThrow();
    expect(() => loadConfig({ ...base, RUNTIME: "kubernetes" })).toThrow(/REGISTRY/);
  });
});
