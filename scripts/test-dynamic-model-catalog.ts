import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginCredentialFlight, promoteCheckpoint } from "../src/auth/checkpoint.js";
import { normalizeQuotaModels, type QuotaSnapshot } from "../src/auth/quota-snapshot.js";
import { accountModelIds, accountSupportsModel } from "../src/compat/account-catalog.js";
import { CODEX_CATALOG, codexThinking } from "../src/compat/catalog.js";
import { normalizeNativeGeminiRequest } from "../src/compat/native-gemini.js";
import AntigravityMagpie, { _internal } from "../src/magpie.js";

const now = Date.now();
const cred = (quota: QuotaSnapshot) =>
  ({
    type: "oauth",
    access: "fixture-dynamic-token",
    refresh: "fixture-dynamic-refresh",
    expires: now + 3600_000,
    email: "dynamic@example.invalid",
    projectId: "fixture-project",
    subject: "subject:dynamic",
    identity: {
      observedAt: now,
      email: "dynamic@example.invalid",
      projectId: "fixture-project",
      currentTier: { id: "g1-pro-tier" },
    },
    quota,
  }) as any;

// Guard: gemini-helium must NOT be hardcoded in CODEX_CATALOG.
assert.ok(
  !CODEX_CATALOG.some((entry) => entry.id.includes("helium")),
  "gemini-helium must work dynamically without hardcoding in CODEX_CATALOG",
);

// 1. Exact gemini-helium-* scenario (mixed quotaInfo, missing displayNames, -tiered-* siblings, Nano Banana 3)
{
  const q = normalizeQuotaModels(
    {
      models: {
        "gemini-helium-low": {
          displayName: "Gemini Helium (Low)",
          supportsImages: true,
          supportsThinking: true,
          maxTokens: 1048576,
          maxOutputTokens: 65536,
          quotaInfo: { remainingFraction: 0.9 },
        },
        "gemini-helium-medium": {
          displayName: "Gemini Helium (Medium)",
          supportsImages: true,
          supportsThinking: true,
          maxTokens: 1048576,
          maxOutputTokens: 65536,
          quotaInfo: { remainingFraction: 0.9 },
        },
        "gemini-helium-high": {
          displayName: "",
          supportsImages: true,
          supportsThinking: true,
          maxTokens: 1048576,
          maxOutputTokens: 65536,
        },
        "gemini-helium-xhigh": {
          displayName: "",
          supportsImages: true,
          maxTokens: 1048576,
          maxOutputTokens: 65536,
        },
        "gemini-helium-tiered-high": { displayName: "" },
        "gemini-helium-tiered-xhigh": { displayName: "" },
        "gemini-nano-banana-3": {
          displayName: "Nano Banana 3",
          supportsImages: true,
          maxTokens: 65536,
          maxOutputTokens: 8192,
        },
        "gemini-pro-orchestrator": {
          displayName: "Gemini Pro Orchestrator",
          quotaInfo: { remainingFraction: 1 },
        },
      },
    },
    now,
  );

  // Full catalog metadata preserved even without quotaInfo
  assert.equal(q.catalogModels?.["gemini-helium-high"]?.maxTokens, 1048576);
  assert.equal(q.catalogModels?.["gemini-nano-banana-3"]?.displayName, "Nano Banana 3");
  assert.equal(q.catalogModels?.["gemini-nano-banana-3"]?.supportsImages, true);

  // -tiered-* hidden automatically via generic sibling rule
  const projected = accountModelIds(q);
  assert.ok(!projected.includes("gemini-helium-tiered-high"));
  assert.ok(!projected.includes("gemini-helium-tiered-xhigh"));
  assert.ok(projected.includes("gemini-helium-low"));
  assert.ok(projected.includes("gemini-helium-high"));
  assert.ok(projected.includes("gemini-helium-xhigh"));
  assert.ok(projected.includes("gemini-nano-banana-3"));
  assert.ok(projected.includes("gemini-pro-orchestrator"));

  // Magpie modelView collapses gemini-helium-* into ONE family with canonical variants
  const views = _internal.modelView(cred(q)) as Record<string, any>;
  const heliumKeys = Object.keys(views).filter((id) => id.startsWith("gemini-helium"));
  assert.deepEqual(heliumKeys, ["gemini-helium"]);
  const helium = views["gemini-helium"];
  assert.equal(helium.name, "Gemini Helium");
  assert.deepEqual(Object.keys(helium.variants), ["low", "medium", "high", "xhigh"]);
  assert.equal(helium.capabilities.reasoning, true);
  assert.equal(helium.capabilities.attachment, true);
  assert.equal(helium.capabilities.input.image, true);
  assert.deepEqual(helium.limit, { context: 1048576, output: 65536 });

  // Nano Banana 3 stays visible with its displayName and capabilities
  assert.equal(views["gemini-nano-banana-3"]?.name, "Nano Banana 3");
  assert.equal(views["gemini-nano-banana-3"]?.variants, undefined);
  assert.equal(views["gemini-nano-banana-3"]?.capabilities.input.image, true);

  // Orchestrator stays hidden from modelView but remains requestable
  assert.equal(views["gemini-pro-orchestrator"], undefined);
  assert.equal(accountSupportsModel(q, "gemini-pro-orchestrator"), true);

  // Official quota grouping places gemini-helium in Gemini Models, no Reported quota
  q.groupsObserved = true;
  q.groups = [
    {
      displayName: "Gemini Models",
      description: "",
      buckets: [
        {
          bucketId: "gemini-5h",
          window: "5h",
          remainingFraction: 0.9,
          fractionPresent: true,
          resetTime: new Date(now + 3600_000).toISOString(),
          observedAt: now,
          observationSeq: 1,
          ttlSeconds: 7200,
        },
      ],
    },
  ];
  const usage = _internal.usageView(cred(q));
  const poolRow = usage.windows.find((w: any) => w.pool === "Gemini Models" && !w.family) as any;
  assert.ok(poolRow);
  assert.ok(poolRow.models.includes("gemini-helium"));
  assert.ok(!poolRow.models.includes("gemini-pro-orchestrator"));
  assert.ok(!usage.windows.some((w: any) => w.name === "Reported quota"));
  console.log("PASS dynamic gemini-helium-* collapsing, display name, tiered hiding, Nano Banana 3, and official quota pool");
}

// 2. Upstream groupedModels + tieredModelIds (nested + array) + tabModelIds + disabled + isInternal
{
  const q = normalizeQuotaModels(
    {
      models: {
        "gemini-3.8-flash-tiered": {
          displayName: "Gemini 3.8 Flash",
          supportsImages: true,
          supportsThinking: true,
          quotaInfo: { remainingFraction: 0.8 },
        },
        "gemini-krypton-low": { displayName: "", supportsThinking: true },
        "gemini-krypton-high": { displayName: "", supportsThinking: true },
        "gemini-krypton-tiered-pro": { displayName: "Internal Tiered" },
        "gemini-krypton-tiered-xhigh": { displayName: "Internal Tiered XHigh" },
        "gemini-disabled-model": { displayName: "Disabled Model", disabled: true },
        "gemini-internal-model": { displayName: "Internal Model", isInternal: true },
        "autocomplete-v2": { displayName: "Tab Autocomplete" },
      },
      groupedModels: {
        "gemini-krypton": {
          displayName: "Gemini Krypton Ultra",
          supportedThinkingLevels: ["THINKING_LEVEL_LOW", "THINKING_LEVEL_HIGH"],
        },
      },
      tieredModelIds: {
        flash: "gemini-3.8-flash-tiered",
        pro: "gemini-krypton-tiered-pro",
        extra: ["gemini-krypton-tiered-xhigh"],
      },
      tabModelIds: ["autocomplete-v2"],
    },
    now,
  );

  const ids = accountModelIds(q);
  // CODEX_CATALOG legacy backing wire gemini-3.8-flash-tiered still publishes gemini-3.8-flash-*
  assert.ok(ids.includes("gemini-3.8-flash-low"));
  assert.ok(ids.includes("gemini-3.8-flash-high"));
  assert.ok(!ids.includes("gemini-krypton-tiered-pro"));
  assert.ok(!ids.includes("gemini-krypton-tiered-xhigh"));
  assert.ok(!ids.includes("gemini-disabled-model"));
  assert.ok(!ids.includes("gemini-internal-model"));
  assert.ok(!ids.includes("autocomplete-v2"));
  assert.equal(accountSupportsModel(q, "gemini-disabled-model"), false);
  assert.equal(accountSupportsModel(q, "gemini-internal-model"), false);
  assert.equal(accountSupportsModel(q, "autocomplete-v2"), false);

  const views = _internal.modelView(cred(q)) as Record<string, any>;
  assert.deepEqual(Object.keys(views["gemini-3.8-flash"].variants), ["low", "medium", "high"]);
  assert.equal(views["gemini-krypton"].name, "Gemini Krypton Ultra");
  assert.deepEqual(Object.keys(views["gemini-krypton"].variants), ["low", "high"]);
  console.log("PASS upstream groupedModels, nested tieredModelIds, tabModelIds, disabled and isInternal filtering");
}

// 3. humanizePublicId fallback when all displayNames are empty + non-thinking guard
{
  const q = normalizeQuotaModels(
    {
      models: {
        "gemini-xenon-low": { displayName: "" },
        "gemini-xenon-high": { displayName: "" },
        "gemini-radon-high": { displayName: "" },
        "claude-opus-6-0": { displayName: "" },
        "gemini-static-low": { displayName: "Static Low", supportsThinking: false },
        "gemini-static-high": { displayName: "Static High", supportsThinking: false },
      },
    },
    now,
  );
  const views = _internal.modelView(cred(q)) as Record<string, any>;
  assert.equal(views["gemini-xenon"].name, "Gemini Xenon");
  assert.deepEqual(Object.keys(views["gemini-xenon"].variants), ["low", "high"]);
  assert.equal(views["gemini-radon-high"].name, "Gemini Radon High");
  assert.equal(views["claude-opus-6-0"].name, "Claude Opus 6.0");
  // Explicitly non-thinking siblings are not collapsed
  assert.equal(views["gemini-static"], undefined);
  assert.equal(views["gemini-static-low"].name, "Static Low");
  assert.equal(views["gemini-static-high"].name, "Static High");
  console.log("PASS humanizePublicId fallback and explicit non-thinking guard");
}

// 4. Backward compatibility with legacy persisted QuotaSnapshot (lacking new optional fields)
{
  const legacy: QuotaSnapshot = {
    schemaVersion: 2,
    updatedAt: now,
    forbidden: false,
    models: [
      {
        modelId: "gemini-helium-low",
        displayName: "Gemini Helium (Low)",
        supportsImages: true,
        supportsThinking: true,
        maxTokens: 500000,
        maxOutputTokens: 32000,
        fractionPresent: true,
        remainingFraction: 0.5,
        remainingPercent: 50,
        resetTime: "",
      },
      {
        modelId: "gemini-helium-high",
        displayName: "",
        supportsImages: true,
        supportsThinking: true,
        maxTokens: 500000,
        maxOutputTokens: 32000,
        fractionPresent: true,
        remainingFraction: 0.5,
        remainingPercent: 50,
        resetTime: "",
      },
    ],
    catalogModelIds: ["gemini-helium-low", "gemini-helium-high", "gemini-helium-tiered-high"],
    internalModelIds: [],
    modelForwardingRules: {},
    groups: [],
    groupsObserved: false,
    aiCreditsObserved: false,
    warnings: [],
  };
  const views = _internal.modelView(cred(legacy)) as Record<string, any>;
  assert.equal(views["gemini-helium"].name, "Gemini Helium");
  assert.deepEqual(Object.keys(views["gemini-helium"].variants), ["low", "high"]);
  assert.equal(views["gemini-helium-tiered-high"], undefined);
  console.log("PASS backward compatibility with legacy persisted QuotaSnapshot");
}

// 5. Dynamic codexThinking & normalizeNativeGeminiRequest
{
  assert.deepEqual(codexThinking("gemini-helium-low", "gemini-helium-low"), {
    thinkingLevel: "LOW",
  });
  assert.deepEqual(codexThinking("gemini-helium-xhigh", "gemini-helium-xhigh"), {
    thinkingLevel: "XHIGH",
  });
  assert.deepEqual(codexThinking("gemini-helium", "gemini-helium-medium"), {
    thinkingLevel: "MEDIUM",
  });
  assert.equal(codexThinking("gemini-nano-banana-3", "gemini-nano-banana-3"), undefined);
  assert.equal(codexThinking("claude-opus-6-high", "claude-opus-6-high"), undefined);
  assert.deepEqual(codexThinking("gemini-4-argon-low", "gemini-4-argon-high", "high"), {
    thinkingLevel: "LOW",
  });
  assert.deepEqual(codexThinking("gemini-3.7-flash-high", "gemini-3.7-flash-tiered"), {
    thinkingBudget: 24576,
    includeThoughts: true,
  });

  const req: any = { contents: [{ role: "user", parts: [{ text: "hi" }] }] };
  normalizeNativeGeminiRequest(req, "gemini-helium-xhigh", "gemini-helium-xhigh", true);
  assert.deepEqual(req.generationConfig.thinkingConfig, { thinkingLevel: "XHIGH" });
  console.log("PASS dynamic codexThinking and normalizeNativeGeminiRequest");
}

// 6. End-to-end nativeFetch dynamic routing + direct wire + invalid effort + orchestrator
{
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "dynamic-magpie-"));
  const q = normalizeQuotaModels(
    {
      models: {
        "gemini-helium-low": { displayName: "Gemini Helium (Low)", supportsThinking: true },
        "gemini-helium-medium": { displayName: "Gemini Helium (Medium)", supportsThinking: true },
        "gemini-helium-high": { displayName: "", supportsThinking: true },
        "gemini-helium-xhigh": { displayName: "", supportsThinking: true },
        "gemini-helium-tiered-high": { displayName: "" },
        "gemini-pro-orchestrator": { displayName: "Orchestrator" },
      },
    },
    now,
  );
  let stored = cred(q);
  promoteCheckpoint(beginCredentialFlight(stored), stored);
  const plugin = await AntigravityMagpie({
    client: {
      auth: {
        async set({ body }) {
          stored = body;
        },
      },
    },
  });
  const loader = await plugin.auth.loader(async () => stored);
  const sent: Array<{ model: string; thinkingLevel?: string }> = [];
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const address = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
    if (address.includes("/token")) {
      return Response.json({
        access_token: "fixture-dynamic-token",
        refresh_token: "fixture-dynamic-refresh",
        expires_in: 3600,
      });
    }
    if (address.includes("/oauth2/v2/userinfo")) {
      return Response.json({
        id: "subject:dynamic",
        email: "dynamic@example.invalid",
        verified_email: true,
      });
    }
    if (address.endsWith(":loadCodeAssist")) {
      return Response.json({
        cloudaicompanionProject: "fixture-project",
        currentTier: { id: "g1-pro-tier" },
        paidTier: { id: "g1-pro-tier", availableCredits: [{ creditAmount: "10" }] },
      });
    }
    if (address.endsWith(":fetchAvailableModels")) {
      return Response.json({
        models: {
          "gemini-helium-low": { displayName: "Gemini Helium (Low)", supportsThinking: true },
          "gemini-helium-medium": { displayName: "Gemini Helium (Medium)", supportsThinking: true },
          "gemini-helium-high": { displayName: "", supportsThinking: true },
          "gemini-helium-xhigh": { displayName: "", supportsThinking: true },
          "gemini-helium-tiered-high": { displayName: "" },
          "gemini-pro-orchestrator": { displayName: "Orchestrator" },
        },
      });
    }
    if (address.endsWith(":retrieveUserQuotaSummary")) {
      return Response.json({ groups: [] });
    }
    const body = JSON.parse(String(init?.body ?? "{}"));
    sent.push({
      model: body.model,
      thinkingLevel: body.request?.generationConfig?.thinkingConfig?.thinkingLevel,
    });
    return Response.json({
      response: {
        candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
      },
    });
  }) as typeof fetch;

  try {
    const reqBody = JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hello" }] }] });

    // Family + low effort
    const rLow = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-helium:generateContent",
      { method: "POST", headers: { "x-magpie-effort": "low" }, body: reqBody },
    );
    assert.equal(rLow.status, 200);
    assert.equal(rLow.headers.get("x-magpie-sent-model"), "gemini-helium-low");

    // Family + default effort (-> high)
    const rDefault = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-helium:generateContent",
      { method: "POST", body: reqBody },
    );
    assert.equal(rDefault.status, 200);
    assert.equal(rDefault.headers.get("x-magpie-sent-model"), "gemini-helium-high");

    // Family + xhigh effort
    const rXhigh = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-helium:generateContent",
      { method: "POST", headers: { "x-magpie-effort": "xhigh" }, body: reqBody },
    );
    assert.equal(rXhigh.status, 200);
    assert.equal(rXhigh.headers.get("x-magpie-sent-model"), "gemini-helium-xhigh");

    // Family + unsupported effort -> 400
    const rBad = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-helium:generateContent",
      { method: "POST", headers: { "x-magpie-effort": "ultra" }, body: reqBody },
    );
    assert.equal(rBad.status, 400);
    assert.match(await rBad.text(), /'low', 'medium', 'high', 'xhigh'/);

    // Direct wire ID request
    const rDirect = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-helium-medium:generateContent",
      { method: "POST", body: reqBody },
    );
    assert.equal(rDirect.status, 200);

    // Orchestrator hidden from display, still requestable (never 404)
    const rOrch = await loader.fetch(
      "https://antigravity.invalid/v1beta/models/gemini-pro-orchestrator:generateContent",
      { method: "POST", body: reqBody },
    );
    assert.equal(rOrch.status, 200);

    assert.deepEqual(sent, [
      { model: "gemini-helium-low", thinkingLevel: "LOW" },
      { model: "gemini-helium-high", thinkingLevel: "HIGH" },
      { model: "gemini-helium-xhigh", thinkingLevel: "XHIGH" },
      { model: "gemini-helium-medium", thinkingLevel: "MEDIUM" },
      { model: "gemini-pro-orchestrator", thinkingLevel: undefined },
    ]);
    console.log("PASS nativeFetch dynamic family routing, direct wire, effort validation, and orchestrator requestability");
  } finally {
    globalThis.fetch = savedFetch;
  }
}

// 7. Regression: unsuffixed base ID alongside tier siblings must NOT overwrite collapsed family;
// groupedModels colliding with CODEX_CATALOG must keep CODEX_CATALOG priority without duplicates;
// codexModelBaseName strips (Extra High), (XHigh), (X-High); whitespace-only displayName trimmed.
{
  const q = normalizeQuotaModels(
    {
      models: {
        "gemini-3.8-flash-tiered": {
          displayName: "Gemini 3.8 Flash",
          supportsThinking: true,
          quotaInfo: { remainingFraction: 0.9 },
        },
        "gemini-helium": { displayName: "   " },
        "gemini-helium-low": { displayName: "Gemini Helium (X-High)", supportsThinking: true },
        "gemini-helium-high": { displayName: "   ", supportsThinking: true },
        "gemini-krypton": { displayName: "Gemini Krypton Base" },
        "gemini-krypton-low": { displayName: "Gemini Krypton (Extra High)", supportsThinking: true },
        "gemini-krypton-high": { displayName: "", supportsThinking: true },
      },
      groupedModels: {
        "gemini-3.8-flash": {
          displayName: "Override Attempt",
          supportedThinkingLevels: ["low"],
        },
        "gemini-krypton": {
          displayName: "Gemini Krypton (XHigh)",
          supportedThinkingLevels: ["low", "high"],
        },
      },
    },
    now,
  );
  assert.equal(q.catalogModels?.["gemini-helium"]?.displayName, undefined);
  const views = _internal.modelView(cred(q)) as Record<string, any>;
  // CODEX_CATALOG wins over groupedModels without duplicates
  assert.deepEqual(Object.keys(views["gemini-3.8-flash"].variants), ["low", "medium", "high"]);
  assert.equal(views["gemini-3.8-flash"].name, "Gemini 3.8 Flash");
  // Unsuffixed base ID does NOT overwrite suffix-collapsed family
  assert.equal(views["gemini-helium"].name, "Gemini Helium");
  assert.deepEqual(Object.keys(views["gemini-helium"].variants), ["low", "high"]);
  // Unsuffixed base ID does NOT overwrite groupedModels family
  assert.equal(views["gemini-krypton"].name, "Gemini Krypton");
  assert.deepEqual(Object.keys(views["gemini-krypton"].variants), ["low", "high"]);
  console.log("PASS regression: unsuffixed base ID collision, CODEX_CATALOG priority, X-High stripping, and trimmed displayName");
}
