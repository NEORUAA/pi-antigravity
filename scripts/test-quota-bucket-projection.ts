import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createInterface } from "node:readline";
const root = process.cwd();
mkdirSync(resolve(".cache"), { recursive: true });
const temp = mkdtempSync(resolve(".cache/native-quota-"));
mkdirSync(temp, { recursive: true });
const home = join(temp, "home");
mkdirSync(home, { recursive: true });
const authPath = join(temp, "plugin-auth.json"),
  calls = join(temp, "calls.jsonl");
writeFileSync(
  authPath,
  JSON.stringify(
    Object.fromEntries(
      ["A", "B", "C"].map((t) => [
        t === "A" ? "pi-antigravity" : "pi-antigravity#" + t,
        {
          type: "oauth",
          access: "fixture-" + t,
          refresh: "fixture-" + t + "-refresh",
          expires: Date.now() + 3600000,
        },
      ]),
    ),
  ),
);
const syntheticEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(
      ([k]) => !k.startsWith("ANTIGRAVITY_") && !k.startsWith("NOAGY_"),
    ),
  ),
  ANTIGRAVITY_CLIENT_ID: "fixture-client.apps.googleusercontent.com",
  ANTIGRAVITY_CLIENT_SECRET: "fixture-public-client",
};
const bun = execFileSync("bun", ["-p", "process.execPath"], { encoding: "utf8" }).trim();
function start(layout) {
  const dir = mkdtempSync(join(temp, "case-")),
    home = join(dir, "home"),
    authPath = join(dir, "plugin-auth.json"),
    layoutPath = join(dir, "layout.json");
  mkdirSync(home);
  writeFileSync(
    authPath,
    JSON.stringify({
      "pi-antigravity": {
        type: "oauth",
        access: "fixture-A",
        refresh: "fixture-A-refresh",
        expires: Date.now() + 3600000,
      },
    }),
  );
  writeFileSync(layoutPath, JSON.stringify(layout));
  const child = spawn(
    bun,
    [
      "--preload",
      resolve("scripts/native-quota-preload.mjs"),
      resolve("scripts/fixtures/magpie-host/host.js"),
    ],
    {
      cwd: root,
      env: {
        ...syntheticEnv,
        NODE_OPTIONS: "",
        HOME: home,
        PI_CODING_AGENT_DIR: join(home, "pi"),
        ANTIGRAVITY_COMPAT_PROFILE: "codex",
        NOAGY_COMPAT_PROFILE: "codex",
        MAGPIE_FIXTURE_CALLS: calls,
        MAGPIE_FIXTURE_QUOTA_LAYOUT: layoutPath,
        MAGPIE_FIXTURE_RECOVER: join(temp, "recover-T"),
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const pending = new Map<
    number,
    { resolve: (x: any) => void; reject: (e: Error) => void; events: any[]; abortOnChunk?: boolean }
  >();
  let id = 0,
    err = "";
  child.stderr.on("data", (b) => {
    err += String(b);
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const m = JSON.parse(line),
      p = pending.get(m.id);
    if (!p) return;
    if (m.event) {
      p.events.push(m);
      if (m.event === "chunk" && p.abortOnChunk) {
        child.stdin.write(JSON.stringify({ method: "abort", params: { id: m.id } }) + "\n");
        pending.delete(m.id);
        p.resolve({ events: p.events, aborted: true });
      }
      return;
    }
    if (m.error) {
      pending.delete(m.id);
      if (p.events.length) p.resolve({ events: p.events, error: m.error.message });
      else p.reject(new Error(m.error.message + "; host stderr: " + err));
    } else if ("result" in m) {
      pending.delete(m.id);
      p.resolve(p.events.length ? { events: p.events, result: m.result } : m.result);
    }
  });
  child.on("exit", (code) => {
    for (const p of pending.values()) p.reject(new Error("host exited " + code + ": " + err));
  });
  const call = (method: string, params: unknown, abortOnChunk = false) =>
    new Promise<any>((res, rej) => {
      const n = ++id;
      const timer = setTimeout(() => {
        pending.delete(n);
        rej(new Error("host RPC timeout: " + method + " " + err));
      }, 20000);
      pending.set(n, {
        events: [],
        abortOnChunk,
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
        piPath: resolve("scripts/fixtures/magpie-host/pi.js"),
        plugins: [{ spec: "fixture-installed-root", target: root }],
      });
      assert(!r.plugins[0].error, JSON.stringify(r));
    },
    async close() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill();
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
        child.stdin.end();
      });
    },
  };
}

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
const ui = readFileSync("scripts/fixtures/magpie-host/ui-quota.js", "utf8"),
  provenance = JSON.parse(readFileSync("scripts/fixtures/magpie-host/ui-provenance.json", "utf8"));
assert.equal(createHash("sha256").update(ui).digest("hex"), provenance.extractSHA256);
const el = (tag, cls = "", text = "") => ({
  tag,
  cls,
  text,
  children: [],
  style: {},
  classList: { add() {} },
  append(...v) {
    this.children.push(...v);
  },
});
const sandbox = {
  el,
  t: (text, vars = {}) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? k),
  quotaLeft: true,
  quotaCount: () => "",
  capMark: () => {},
  intlLang: () => "en",
  resetText: () => "",
  resetInText: () => "",
  runsOutText: () => "",
  shortWindow: (x) => x,
  quotaError: (x) => x,
};
const render = runInNewContext(ui + "\n({accountQuota,familyWindows})", sandbox);
const visible = (node) =>
  [node?.text ?? "", ...(node?.children ?? []).flatMap(visible)].filter(Boolean);
const hostProvenance = JSON.parse(
  readFileSync("scripts/fixtures/magpie-host/provenance.json", "utf8"),
);
for (const [name, sha] of Object.entries(hostProvenance.gitBlobSHA)) {
  const bytes = readFileSync("scripts/fixtures/magpie-host/" + name);
  assert.equal(
    createHash("sha1")
      .update("blob " + bytes.length + "\0")
      .update(bytes)
      .digest("hex"),
    sha,
    "host fixtures must remain unmodified",
  );
}
const source = JSON.parse(readFileSync("scripts/fixtures/quota-host-oracle.json", "utf8"));
const catalogId = (id: string) =>
  id.replace(/^(gemini-3\.7-flash|gemini-4-argon)-(low|medium|high)$/, "$1");
const OFFICIAL = new Set(["Gemini Models", "Claude and GPT models"]);
let layouts = 0;
for (const fixture of source.cases) {
  const host = start(fixture.groups);
  try {
    await host.init();
    const result = await host.call("check", { provider: "pi-antigravity" });
    const compact = render.familyWindows(result.usage.windows);
    const pools = result.usage.windows.filter((w) => w.pool && !w.family);
    const members = result.usage.windows.filter((w) => w.family);
    assert.deepEqual(
      [...result.models].sort(),
      [...new Set(Object.keys(fixture.expected).map(catalogId))].sort(),
    );
    for (const row of [...pools, ...members]) {
      assert(
        !row.pool || OFFICIAL.has(row.pool),
        fixture.name + ": only official pool labels, got " + row.pool,
      );
    }
    assert(
      !result.usage.windows.some((w) => w.name === "Reported quota" || /argon/i.test(String(w.pool ?? ""))),
      fixture.name + ": no Reported quota or Argon third pool",
    );
    assert(
      !members.some((w) => w.models?.includes("future-model")),
      fixture.name + ": uncovered models do not open private rows",
    );
    const byPoolWindow = new Map();
    for (const row of pools) {
      const key = JSON.stringify([row.pool, row.name]);
      assert(!byPoolWindow.has(key), fixture.name + ": duplicate window under " + row.pool);
      byPoolWindow.set(key, row);
      const shown = compact.find((w) => w.pool === row.pool && w.window === row.name);
      assert(shown, fixture.name + ": summary window visible in actual UI");
      if (row.models?.length) {
        const tip = [...new Set(shown.members.flatMap((m) => m.models))].sort();
        assert.deepEqual(tip, [...row.models].sort(), fixture.name + ": tooltip members match pool");
      }
    }
    // Same pool keeps one member set across its windows.
    for (const pool of OFFICIAL) {
      const rows = pools.filter((w) => w.pool === pool);
      for (let i = 1; i < rows.length; i++)
        assert.deepEqual(
          [...rows[i].models].sort(),
          [...rows[0].models].sort(),
          fixture.name + ": " + pool + " windows share membership",
        );
    }
    assert(!result.usage.error || pools.length || result.usage.balance, fixture.name);
    assert(!result.usage.error, fixture.name);
    layouts++;
    console.log("PASS actual host/UI official-pool layout: " + fixture.name);
  } finally {
    await host.close();
  }
}
console.log(`PASS ${layouts} actual-host/UI official quota pool layouts`);
