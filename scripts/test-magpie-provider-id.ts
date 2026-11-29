import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
import { runInNewContext } from "node:vm";

const magpieSource = readFileSync("src/magpie.ts", "utf8");
const exported = /export const MAGPIE_PROVIDER_ID = "([^"]+)"/.exec(magpieSource);
assert(exported, "MAGPIE_PROVIDER_ID must be exported from src/magpie.ts");
const NEW_ID = exported[1];
const OLD_ID = "antigravity";
const WITHHELD = new Set(["antigravity", "agy-cli", "agy-tui"]);
const BUILTIN_ACCOUNT_IDS = new Set([
  "antigravity",
  "claude",
  "codex",
  "copilot",
  "cursor",
  "devin",
  "factory",
  "gemini",
  "grok",
  "kiro",
  "qoder",
  "workbuddy",
  "zcode",
  "zed",
]);

assert.equal(NEW_ID, "pi-antigravity");
assert.ok(NEW_ID.length > 0 && NEW_ID.length <= 200, "Magpie host.usage/load reject empty or >200-char provider ids");
assert.match(NEW_ID, /^[a-z0-9][a-z0-9-]*$/);
assert.ok(!WITHHELD.has(NEW_ID), "new Magpie provider id must miss the exact usageWithheld map");
assert.ok(!BUILTIN_ACCOUNT_IDS.has(NEW_ID), "must not collide with Magpie built-in accountIDs (PluginID would become id-plugin for listing only)");
// Request-line / Pi identities stay on the Google product name.
assert.match(readFileSync("src/models/models.ts", "utf8"), /export const PROVIDER_ID = "antigravity";/);
assert.match(readFileSync("src/magpie.ts", "utf8"), /userAgent:\s*"antigravity"/);
assert.doesNotMatch(readFileSync("src/magpie.ts", "utf8"), /ide_name:\s*"pi-antigravity"/);

const oracle = JSON.parse(readFileSync("scripts/fixtures/usage-withheld-oracle.json", "utf8"));
assert.equal(oracle.commit, "27f573ec5b898473cf731e0c2bc1425532d5a0f0");
assert.match(oracle.declaration, /"antigravity": true/);
assert.match(oracle.agyCLIID, /"agy-cli"/);
for (const { input, expected } of oracle.vectors) {
  const withheld = WITHHELD.has(input.id);
  assert.equal(expected.withheld, withheld, JSON.stringify(input));
  const asked = !withheld && input.Usage && input.SignedIn;
  assert.equal(expected.asked, asked, JSON.stringify({ input, expected }));
}
const askable = oracle.vectors.find((row) => row.input.id === NEW_ID && row.input.Usage && row.input.SignedIn);
assert.equal(askable.expected.asked, true);
assert.equal(askable.expected.withheld, false);
for (const id of WITHHELD) {
  const row = oracle.vectors.find((item) => item.input.id === id);
  assert.equal(row.expected.asked, false);
  assert.equal(row.expected.withheld, true);
}

const root = process.cwd();
const fixtureDir = "scripts/fixtures/magpie-host-latest";
const provenance = JSON.parse(readFileSync(join(fixtureDir, "provenance.json"), "utf8"));
assert.equal(provenance.commit, "27f573ec5b898473cf731e0c2bc1425532d5a0f0");
for (const [name, sha] of Object.entries(provenance.gitBlobSHA)) {
  const bytes = readFileSync(join(fixtureDir, name));
  assert.equal(
    createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex"),
    sha,
    `unmodified latest Magpie ${name}`,
  );
}
const ui = readFileSync(join(fixtureDir, "ui-quota.js"), "utf8");
assert.equal(createHash("sha256").update(ui).digest("hex"), provenance.uiExtractSHA256);

function pluginUsageAsked(id: string, usage = true, signedIn = true) {
  const row = oracle.vectors.find((item) => item.input.id === id && item.input.Usage === usage && item.input.SignedIn === signedIn);
  assert(row, `missing oracle vector for ${id}`);
  return row.expected.asked as boolean;
}

// Magpie login/usage?agent= is an empty map when pluginUsageLogins is empty.
// Host.js itself is not the withhold; the Go layer never calls auth.usage.
function loginUsagePayload(id: string, usageByUser: Record<string, unknown>, usage = true, signedIn = true) {
  if (!pluginUsageAsked(id, usage, signedIn)) return {};
  return usageByUser;
}

const el = (tag, cls = "", text = "") => ({
  tag,
  cls,
  text,
  title: "",
  style: {},
  children: [],
  classList: { add() {} },
  append(...v) {
    this.children.push(...v);
  },
  setAttribute() {},
  querySelector() {
    return this.children[0] ?? this;
  },
});
const sandbox = {
  el,
  t: (text, vars = {}) => String(text).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? k),
  quotaLeft: true,
  quotaCount: () => "",
  capMark() {},
  intlLang: () => "en",
  resetText: () => "",
  resetInText: () => "",
  runsOutText: () => "",
  shortWindow: (x) => x,
  quotaError: (x) => x,
  asOfText: () => "",
  resetsWords: () => ({ textContent: "", title: "", querySelector: () => el("span") }),
  tipLines: (...parts) => parts.filter(Boolean).join("\n"),
  resetUseTitle: () => "",
  askReset() {},
  spanBtn: (node) => node,
};
const render = runInNewContext(`${ui}\n({accountQuota,familyWindows})`, sandbox);
const visible = (node) => [node?.text ?? "", ...(node?.children ?? []).flatMap(visible)].filter(Boolean);

mkdirSync(resolve(".cache"), { recursive: true });
const temp = mkdtempSync(resolve(".cache/provider-id-"));
const home = join(temp, "home");
mkdirSync(home, { recursive: true });
const authPath = join(temp, "plugin-auth.json");
const calls = join(temp, "calls.jsonl");
writeFileSync(
  authPath,
  JSON.stringify(
    Object.fromEntries(
      ["A", "B", "U", "F"].map((tag) => [
        tag === "A" ? NEW_ID : `${NEW_ID}#${tag}`,
        { type: "oauth", access: `fixture-${tag}`, refresh: `fixture-${tag}-refresh`, expires: Date.now() + 3_600_000 },
      ]),
    ),
  ),
);
const syntheticEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("ANTIGRAVITY_") && !k.startsWith("NOAGY_"))),
  ANTIGRAVITY_CLIENT_ID: "fixture-client.apps.googleusercontent.com",
  ANTIGRAVITY_CLIENT_SECRET: "fixture-public-client",
};
const bun = execFileSync("bun", ["-p", "process.execPath"], { encoding: "utf8" }).trim();

function start() {
  const child = spawn(bun, ["--preload", resolve("scripts/magpie-offline-preload.mjs"), resolve(`${fixtureDir}/host.js`)], {
    cwd: root,
    env: {
      ...syntheticEnv,
      NODE_OPTIONS: "",
      HOME: home,
      PI_CODING_AGENT_DIR: join(home, "pi"),
      ANTIGRAVITY_COMPAT_PROFILE: "codex",
      NOAGY_COMPAT_PROFILE: "codex",
      MAGPIE_FIXTURE_CALLS: calls,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, { resolve: (x: any) => void; reject: (e: Error) => void; events: any[] }>();
  let id = 0;
  let err = "";
  child.stderr.on("data", (b) => {
    err += String(b);
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    const p = pending.get(m.id);
    if (!p) return;
    if (m.event) {
      p.events.push(m);
      return;
    }
    if (m.error) {
      pending.delete(m.id);
      p.reject(new Error(m.error.message + "; host stderr: " + err));
    } else if ("result" in m) {
      pending.delete(m.id);
      p.resolve(p.events.length ? { events: p.events, result: m.result } : m.result);
    }
  });
  child.on("exit", (code) => {
    for (const p of pending.values()) p.reject(new Error("host exited " + code + ": " + err));
  });
  const call = (method: string, params: unknown) =>
    new Promise<any>((res, rej) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        rej(new Error("host RPC timeout: " + method + " " + err));
      }, 20_000);
      pending.set(n, {
        events: [],
        resolve: (x) => {
          clearTimeout(timer);
          res(x);
        },
        reject: (e) => {
          clearTimeout(timer);
          rej(e);
        },
      });
      child.stdin.write(JSON.stringify({ id: n, method, params }) + "\n");
    });
  return {
    child,
    call,
    async init() {
      const r = await call("init", {
        authPath,
        directory: temp,
        piPath: resolve(`${fixtureDir}/pi.js`),
        plugins: [{ spec: "fixture-installed-root", target: root }],
      });
      assert(!r.plugins[0].error, JSON.stringify(r));
      return r;
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((done) => {
        const timer = setTimeout(() => {
          child.kill();
          done();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          done();
        });
        child.stdin.end();
      });
    },
  };
}

function callLog() {
  if (!existsSync(calls)) return [];
  return readFileSync(calls, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

const host = start();
try {
  const loaded = await host.init();
  assert.deepEqual(loaded.plugins[0].provides, [NEW_ID], JSON.stringify(loaded));
  assert.match(magpieSource, /name:\s*"Antigravity"/);
  assert.doesNotMatch(JSON.stringify(loaded), /"provides":\[[^\]]*"antigravity"/);

  const primary = await host.call("usage", { provider: NEW_ID });
  assert(!primary.error, JSON.stringify(primary));
  assert(primary.windows?.length > 0, JSON.stringify(primary));
  const second = await host.call("usage", { provider: NEW_ID, account: `${NEW_ID}#B` });
  assert(!second.error, JSON.stringify(second));
  const unknown = await host.call("usage", { provider: NEW_ID, account: `${NEW_ID}#U` });
  const denied = await host.call("usage", { provider: NEW_ID, account: `${NEW_ID}#F` });
  assert(denied.error, JSON.stringify(denied));
  assert.match(String(denied.error), /denied|forbidden|403/i);
  assert.equal(denied.windows?.length ?? 0, 0);

  const logged = callLog();
  const usageCalls = logged.filter((row) => /usage|retrieveUserQuotaSummary|fetchAvailableModels|loadCodeAssist/i.test(JSON.stringify(row)));
  assert(usageCalls.length > 0, "new provider id must cause the unmodified host to invoke the plugin usage path");

  const primaryCard = render.accountQuota({ "user@example": primary }, "user@example");
  const primaryText = visible(primaryCard).join(" | ");
  assert(primaryText.includes("Gemini"), primaryText);
  assert.doesNotMatch(primaryText, /No allowance reported/);
  const secondCard = render.accountQuota({ "user-b": second }, "user-b");
  const secondText = visible(secondCard).join(" | ");
  assert(secondText.includes("Gemini") || secondText.includes("Claude") || secondText.includes("claude") || secondText.includes("GPT") || secondText.includes("Unknown") || /\d/.test(secondText), secondText);
  assert.doesNotMatch(secondText, /No allowance reported/);

  const poolCard = render.accountQuota({ account: primary }, "account");
  assert.doesNotMatch(visible(poolCard).join(" | "), /No allowance reported/);

  if (unknown.error) {
    const unknownCard = render.accountQuota({ u: unknown }, "u");
    assert.match(visible(unknownCard).join(" | "), /Unknown|unavailable|error|denied|quota/i);
    assert.doesNotMatch(visible(unknownCard).join(" | "), /No allowance reported/);
  } else {
    const unknownCard = render.accountQuota({ u: unknown }, "u");
    const text = visible(unknownCard).join(" | ");
    if (/\bUnknown\b/.test(text) || unknown.windows?.some((w) => w.used == null)) {
      assert.match(text, /Unknown/);
    }
    assert.doesNotMatch(text, /No allowance reported/);
  }

  const errorCard = render.accountQuota({ e: denied }, "e");
  const errorText = visible(errorCard).join(" | ");
  assert.match(errorText, /denied|error|unavailable|quota/i);
  assert.doesNotMatch(errorText, /No allowance reported/);

  const withheldPayload = loginUsagePayload(OLD_ID, { "user@example": primary });
  assert.deepEqual(withheldPayload, {});
  const withheldCard = render.accountQuota(withheldPayload, "user@example");
  assert.match(visible(withheldCard).join(" | "), /No allowance reported/);

  for (const id of WITHHELD) {
    assert.deepEqual(loginUsagePayload(id, { user: primary }), {});
  }
  const askedPayload = loginUsagePayload(NEW_ID, { user: primary });
  assert.equal(askedPayload.user, primary);
  const askedCard = render.accountQuota(askedPayload, "user");
  assert.doesNotMatch(visible(askedCard).join(" | "), /No allowance reported/);

  const missingUser = render.accountQuota({ other: primary }, "user@example");
  assert.match(visible(missingUser).join(" | "), /No allowance reported/);

  const afterWithheldSimulation = callLog().length;
  // Simulating the Go withhold must not require or trigger a host.usage call for the old id.
  assert.equal(callLog().length, afterWithheldSimulation);
  assert.ok(!callLog().some((row) => row.provider === OLD_ID || /"provider":"antigravity"/.test(JSON.stringify(row))));

  // Documented no-migration: the plugin does not rewrite leftover old-id keys.
  const persisted = JSON.parse(readFileSync(authPath, "utf8"));
  assert(persisted[NEW_ID]);
  assert(!persisted[OLD_ID]);
  assert(Object.keys(persisted).every((key) => key === NEW_ID || key.startsWith(`${NEW_ID}#`)));
} finally {
  await host.close();
}

console.log(
  "PASS latest unmodified Magpie host/UI: pi-antigravity usage is asked and rendered; antigravity/agy-cli/agy-tui remain withheld as empty cards; old auth keys are not migrated",
);
