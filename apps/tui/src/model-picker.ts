import { agentHarnessOf, agentHarnessProduct, hostedProvider, isAgentHarnessModel, searchModels, splitOlderModels, starredModelGroups, wordMatch, type ModelCatalogue, type ModelInfo } from "@moguri-dev/sdk";

/** One row a model picker can choose. `key` is unique within the picker. */
export interface PickerChoice {
  key: string;
  name: string;
  description: string;
  current?: boolean;
  /** Set on the rows `pickerRows` builds from a model: the `ModelInfo.id` a star belongs to, and whether it is starred. */
  modelId?: string;
  starred?: boolean;
  /** Set on a model's second row in the Starred group, so both rows can be highlighted separately. */
  section?: "starred";
  /** Set on the row that shows or hides a provider's older versions: that provider's label. */
  more?: string;
}
/** A choice the filter can search: its model, and the provider name it is grouped under. */
export interface PickerItem extends PickerChoice {
  provider: string;
  model: ModelInfo;
}
/** `count` is the number a heading shows when it is not the number of rows. */
export interface PickerGroup<T> { label: string; items: T[]; count?: number }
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
    [{ kind: "heading", label: group.label, count: group.count ?? group.items.length }, ...group.items.map((item): PickerRow<T> => ({ kind: "item", item }))] : []);
}

const ranked = (items: readonly PickerItem[], query: string) =>
  searchModels(items.map((item) => ({ ...item.model, item })), query, (entry) => entry.item.provider).map((entry) => entry.item);

export const STARRED_LABEL = "Starred";
export const MORE_LABEL = "More models";

/** A provider's current models, then the row for its older versions. While that is closed, an older version in use stays listed. */
function withMoreModels({ label, items }: PickerGroup<PickerItem>, open: boolean): PickerGroup<PickerChoice> {
  const { latest, older } = splitOlderModels(items.map((item) => ({ item, older: item.model.older })));
  if (!older.length) return { label, items };
  const hidden = older.filter(({ item }) => !item.current), current = older.filter(({ item }) => item.current), rows = (entries: typeof older) => entries.map(({ item }) => item);
  const more: PickerChoice = { key: `\u0000more\u0000${label}`, more: label, name: `${open ? "-" : "+"} ${MORE_LABEL} (${open ? older.length : hidden.length})`,
    description: open ? "Older versions. Enter hides them." : "Older versions. Enter shows them." };
  return { label, count: items.length, items: open ? [...rows(latest), more, ...rows(older)] : [...rows(latest), ...rows(current), ...(hidden.length ? [more] : [])] };
}

/**
 * The rows of a model picker. A blank filter lists the pinned rows, then the starred models, then every model under a heading per
 * provider (a starred model is in both), then the actions under their own heading. Older versions sit behind a "More models" row at
 * the end of their provider unless `expanded` names it. Any other filter lists the matches without headings, best match first, older
 * versions included. `favorites` holds the starred `ModelInfo.id` values; one ID is one provider's offering.
 */
export function pickerRows({ pinned = [], models, actions = [], actionsLabel = "", favorites = [], expanded = [], filter }: {
  pinned?: readonly PickerChoice[]; models: readonly PickerItem[]; actions?: readonly PickerItem[]; actionsLabel?: string; favorites?: readonly string[]; expanded?: readonly string[]; filter: string;
}): PickerRow<PickerChoice>[] {
  const item = (item: PickerChoice): PickerRow<PickerChoice> => ({ kind: "item", item });
  const starred = new Set(favorites), marked = models.map((entry): PickerItem => ({ ...entry, modelId: entry.model.id, starred: starred.has(entry.model.id) }));
  if (filter.trim()) return [...pinned.filter((entry) => wordMatch(filter, entry.name)), ...ranked(marked, filter), ...ranked(actions, filter)].map(item);
  const first = starredModelGroups(marked.map((entry) => ({ id: entry.model.id, providerId: entry.model.providerId, entry })), favorites).starred
    .map(({ entry }): PickerItem => ({ ...entry, section: "starred" }));
  return [...pinned.map(item), ...groupedRows<PickerChoice>([{ label: STARRED_LABEL, items: first }, ...groupByProvider(marked, (entry) => entry.provider).map((group) => withMoreModels(group, expanded.includes(group.label))), { label: actionsLabel, items: [...actions] }])];
}

/** What the cursor remembers for a row: its key, kept apart for a model's second row in the Starred group. */
export const rowId = (choice: PickerChoice): string => choice.section ? `\u0000${choice.section}\u0000${choice.key}` : choice.key;

/** The index of the item row with this `rowId`, else the first item row, else -1 when nothing can be selected. */
export function cursorIndex(rows: readonly PickerRow<PickerChoice>[], key: string | null): number {
  const exact = key === null ? -1 : rows.findIndex((row) => row.kind === "item" && rowId(row.item) === key);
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
