import { agentHarnessOf, agentHarnessProduct, hostedProvider, isAgentHarnessModel, searchModels, wordMatch, type ModelCatalogue, type ModelInfo } from "@moguri-dev/sdk";

/** One row a model picker can choose. `key` is unique within the picker. */
export interface PickerChoice {
  key: string;
  name: string;
  description: string;
  current?: boolean;
}
/** A choice the filter can search: its model, and the provider name it is grouped under. */
export interface PickerItem extends PickerChoice {
  provider: string;
  model: ModelInfo;
}
export interface PickerGroup<T> { label: string; items: T[] }
export type PickerRow<T> = { kind: "heading"; label: string; count: number } | { kind: "item"; item: T };

/** The name a picker shows for a model's provider: the profile's own name for it when the catalogue has one. */
export function modelProviderName(model: ModelInfo, catalogue?: ModelCatalogue): string {
  if (model.synthetic) return "Moguri";
  const source = model.source ?? "copilot";
  const harness = isAgentHarnessModel(model) ? agentHarnessOf(model.id) : null;
  if (harness) return agentHarnessProduct(harness);
  if (source === "copilot") return "GitHub Copilot";
  const known = model.providerId === undefined ? undefined :
    catalogue?.providers.find((provider) => provider.source === source && (provider.id === model.providerId || provider.endpointId === model.providerId));
  if (known?.name) return known.name;
  if (source === "hosted") return hostedProvider(model.providerId ?? "")?.name ?? "Hosted account";
  return model.providerId ?? "Local";
}

/** Groups in first-seen order of their label. A caller can put its own groups (such as starred models) before these. */
export function groupByProvider<T>(items: readonly T[], provider: (item: T) => string): PickerGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const label = provider(item), group = groups.get(label);
    if (group) group.push(item); else groups.set(label, [item]);
  }
  return [...groups].map(([label, items]) => ({ label, items }));
}

/** A heading row before each non-empty group's items. */
export function groupedRows<T>(groups: readonly PickerGroup<T>[]): PickerRow<T>[] {
  return groups.flatMap((group): PickerRow<T>[] => group.items.length ?
    [{ kind: "heading", label: group.label, count: group.items.length }, ...group.items.map((item): PickerRow<T> => ({ kind: "item", item }))] : []);
}

const ranked = (items: readonly PickerItem[], query: string) =>
  searchModels(items.map((item) => ({ ...item.model, item })), query, (entry) => entry.item.provider).map((entry) => entry.item);

/**
 * The rows of a model picker. A blank filter lists the pinned rows, then the models under a heading per provider, then the actions
 * under their own heading. Any other filter lists the matches without headings, best match first.
 */
export function pickerRows({ pinned = [], models, actions = [], actionsLabel = "", filter }: {
  pinned?: readonly PickerChoice[]; models: readonly PickerItem[]; actions?: readonly PickerItem[]; actionsLabel?: string; filter: string;
}): PickerRow<PickerChoice>[] {
  const item = (item: PickerChoice): PickerRow<PickerChoice> => ({ kind: "item", item });
  if (filter.trim()) return [...pinned.filter((entry) => wordMatch(filter, entry.name)), ...ranked(models, filter), ...ranked(actions, filter)].map(item);
  return [...pinned.map(item), ...groupedRows<PickerChoice>([...groupByProvider(models, (entry) => entry.provider), { label: actionsLabel, items: [...actions] }])];
}

/** The index of the item row with this key, else the first item row, else -1 when nothing can be selected. */
export function cursorIndex(rows: readonly PickerRow<PickerChoice>[], key: string | null): number {
  const exact = key === null ? -1 : rows.findIndex((row) => row.kind === "item" && row.item.key === key);
  return exact >= 0 ? exact : rows.findIndex((row) => row.kind === "item");
}

/** Moves over item rows only and stops at the first and last one. */
export function moveCursor(rows: readonly PickerRow<PickerChoice>[], from: number, steps: number): number {
  let index = from;
  for (let left = Math.abs(steps), next = index; left > 0; left--) {
    do next += Math.sign(steps); while (rows[next]?.kind === "heading");
    if (!rows[next]) break;
    index = next;
  }
  return index;
}
