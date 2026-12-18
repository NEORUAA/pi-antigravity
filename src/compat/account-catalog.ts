/** Account/public/admin projection from pinned proxy/antigravity_models.go:263-431
 * and auth/store.go:12682-12699. Definitions alone never establish eligibility. */
import { CODEX_CATALOG } from "./catalog.js";
import { trimCodexWhitespace as trim } from "./scaffolding.js";
import type { QuotaSnapshot } from "../auth/quota-snapshot.js";
const publicDefinitions = CODEX_CATALOG.filter((d) => d.wire !== undefined);
const logical = new Set(CODEX_CATALOG.filter((d) => d.wire === undefined).map((d) => d.id));
const tierSuffixes = ["low", "medium", "high", "xhigh"] as const;
const retired = new Set([
  "gemini-3.5-flash",
  "gemini-3.5-flash-extra-low",
  "gemini-3.5-flash-low",
  "gemini-3.5-flash-medium",
  "gemini-3.5-flash-high",
  "gemini-3-flash-agent",
  "gemini-2.5-pro",
]);
const disabled = (id: string) => /(?:^|[-_])disabled(?:[-_]|$)/.test(id.toLowerCase());
const textCompatible = (id: string) =>
  !!trim(id) &&
  !id.toLowerCase().startsWith("imagen") &&
  !id.toLowerCase().includes("-image") &&
  !id.toLowerCase().includes("image-");
const wires = (id: string) => {
  const d = CODEX_CATALOG.find((d) => d.id === id);
  return d ? [...new Set(d.wire ? [d.wire] : d.variants.map((v) => v.wire))] : [];
};
export type ProjectAccountModelOptions = {
  groupedFamilyIds?: readonly string[];
  tieredModelIds?: readonly string[];
  tabModelIds?: readonly string[];
};
export function projectAccountModelIds(
  raw: readonly string[],
  admin = false,
  options?: ProjectAccountModelOptions,
): string[] {
  const available = new Set(raw.map((x) => trim(x).toLowerCase()).filter(Boolean));
  const published = publicDefinitions
    .filter((d) => wires(d.id).every((w) => available.has(w)))
    .map((d) => d.id);
  const knownWires = new Set(
    publicDefinitions.flatMap((d) => wires(d.id)).map((x) => x.toLowerCase()),
  );
  const knownGrouped = new Set([
    ...logical,
    ...(options?.groupedFamilyIds ?? []).map((x) => trim(x).toLowerCase()).filter(Boolean),
  ]);
  const tieredSet = new Set(
    (options?.tieredModelIds ?? []).map((x) => trim(x).toLowerCase()).filter(Boolean),
  );
  const tabSet = new Set(
    (options?.tabModelIds ?? []).map((x) => trim(x).toLowerCase()).filter(Boolean),
  );
  const hasTierSibling = (base: string) =>
    tierSuffixes.some((tier) => available.has(`${base}-${tier}`));
  const discovered = new Set<string>();
  for (const value of raw) {
    const model = trim(value),
      name = model.toLowerCase();
    if (
      name === "gemini-4-argon" ||
      ["chat_20706", "chat_23310"].includes(name) ||
      name.startsWith("tab_") ||
      tabSet.has(name) ||
      tieredSet.has(name) ||
      retired.has(name)
    )
      continue;
    if (
      ["-tiered", "-sonar"].some((marker) => {
        const i = name.indexOf(marker);
        if (i <= 0) return false;
        const rest = name.slice(i + marker.length);
        if (rest && !rest.startsWith("-")) return false;
        const base = name.slice(0, i);
        return knownGrouped.has(base) || hasTierSibling(base);
      })
    )
      continue;
    if (
      available.has("gemini-3.1-flash-lite") &&
      ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-flash-thinking"].includes(name)
    )
      continue;
    const placeholder =
      admin &&
      disabled(model) &&
      Buffer.byteLength(model) <= 200 &&
      !/[\r\n\t ]/.test(model) &&
      textCompatible(model);
    if (
      !knownWires.has(name) &&
      ((textCompatible(model) && !disabled(model)) || placeholder) &&
      !publicDefinitions.some((d) => d.id === name)
    )
      discovered.add(model);
  }
  return [
    ...published,
    ...[...discovered].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
  ];
}
export function accountRawModelIds(snapshot: QuotaSnapshot): string[] {
  if (snapshot.forbidden) return [];
  const excluded = new Set(
    [
      ...snapshot.internalModelIds,
      ...(snapshot.disabledModelIds ?? []),
      ...(snapshot.tabModelIds ?? []),
      ...Object.values(snapshot.catalogModels ?? {})
        .filter((m) => m.disabled === true || m.isInternal === true)
        .map((m) => m.modelId),
    ].map((x) => x.toLowerCase()),
  );
  return [
    ...new Set(
      [
        ...snapshot.catalogModelIds,
        ...Object.keys(snapshot.catalogModels ?? {}),
        ...snapshot.models.map((x) => x.modelId),
      ]
        .map(trim)
        .filter((x) => x && !excluded.has(x.toLowerCase())),
    ),
  ];
}
export function accountModelIds(snapshot: QuotaSnapshot, admin = false): string[] {
  return projectAccountModelIds(accountRawModelIds(snapshot), admin, {
    groupedFamilyIds: snapshot.groupedModels ? Object.keys(snapshot.groupedModels) : undefined,
    tieredModelIds: snapshot.tieredModelIds,
    tabModelIds: snapshot.tabModelIds,
  });
}

export function accountSupportsModel(snapshot: QuotaSnapshot, id: string): boolean {
  if (snapshot.forbidden || disabled(id) || retired.has(id.toLowerCase())) return false;
  const raw = accountRawModelIds(snapshot),
    available = new Set(raw.map((x) => x.toLowerCase()));
  const required = wires(id.toLowerCase());
  return required.length
    ? required.every((x) => available.has(x))
    : accountModelIds(snapshot).some((x) => x.toLowerCase() === id.toLowerCase());
}
