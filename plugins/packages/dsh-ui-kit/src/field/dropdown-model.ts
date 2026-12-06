export interface DropdownOptionModel<TLabel = unknown> {
  value: string;
  label: TLabel;
  disabled?: boolean;
  icon?: unknown;
  danger?: boolean;
  group?: string;
  meta?: unknown;
  searchText?: string;
}

export function filterDropdownOptions<T extends DropdownOptionModel>(
  options: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...options];
  return options.filter((option) => {
    const parts = [
      option.searchText ?? "",
      typeof option.label === "string" ? option.label : "",
      option.group ?? "",
      option.value,
      typeof option.meta === "string" ? option.meta : "",
    ];
    return parts.some((part) => part.toLowerCase().includes(needle));
  });
}

export type DropdownMenuEntry<TItem> =
  | { type: "separator"; id: string }
  | { type: "label"; id: string; text: string }
  | TItem;

export function buildDropdownMenuEntries<
  TOption extends DropdownOptionModel,
  TItem,
>(
  options: readonly TOption[],
  createItem: (option: TOption) => TItem,
): DropdownMenuEntry<TItem>[] {
  const hasGroups = options.some(
    (option) => typeof option.group === "string" && option.group.trim() !== "",
  );
  if (!hasGroups) {
    return options.map(createItem);
  }
  const buckets = new Map<string, TOption[]>();
  for (const option of options) {
    const group = typeof option.group === "string" ? option.group.trim() : "";
    const existing = buckets.get(group);
    if (existing) {
      existing.push(option);
    } else {
      buckets.set(group, [option]);
    }
  }
  const entries: DropdownMenuEntry<TItem>[] = [];
  let groupIndex = 0;
  for (const [group, groupOptions] of buckets.entries()) {
    if (entries.length > 0) {
      entries.push({ type: "separator", id: `__group-sep-${groupIndex}` });
    }
    if (group) {
      entries.push({ type: "label", id: `__group-label-${groupIndex}`, text: group });
    }
    groupIndex += 1;
    for (const option of groupOptions) {
      entries.push(createItem(option));
    }
  }
  return entries;
}
