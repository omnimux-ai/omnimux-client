import { useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import * as primitives from "@deepseek-ai/dsh-client-ui-primitives";

import { IconChevronDownOutline14 as ChevronDown } from "../icons/compat-icons.tsx";

const Menu = primitives.Menu;
import type { MenuEntry, MenuItem } from "@deepseek-ai/dsh-client-ui-primitives";

import { cx } from "../internal/cx.ts";
import { resolveKitLocale } from "../internal/locale.ts";
import { buildDropdownMenuEntries, filterDropdownOptions } from "./dropdown-model.ts";
import css from "./DropdownSelect.module.css";

export interface DropdownOption {
  value: string;
  label: ReactNode;
  disabled?: boolean;
  icon?: ReactNode;
  danger?: boolean;
  group?: string;
  meta?: ReactNode;
  searchText?: string;
}

export interface DropdownSelectProps {
  value?: string;
  options: readonly DropdownOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  id?: string;
  align?: "start" | "end";
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyText?: string;
  maxVisibleRows?: number;
  prefix?: ReactNode;
}

/**
 * 32px select built on the official Menu. Never renders a native `<select>`.
 */
export function DropdownSelect({
  value,
  options,
  onChange,
  placeholder,
  disabled = false,
  className,
  "aria-label": ariaLabel,
  id,
  align = "start",
  searchable = false,
  searchPlaceholder,
  emptyText,
  maxVisibleRows,
  prefix,
}: DropdownSelectProps) {
  const locale = resolveKitLocale();
  const resolvedPlaceholder = placeholder ?? (locale === "en" ? "Select" : "请选择");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const triggerRef = useRef<HTMLButtonElement>(null);
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  const selected = options.find((option) => option.value === value);
  const items = useMemo<MenuEntry[]>(() => {
    const visibleOptions = searchable ? filterDropdownOptions(options, query) : options;
    return buildDropdownMenuEntries(visibleOptions, (option) => {
      const label = option.meta !== undefined ? (
        <span className={css.optionRow}>
          <span className={css.optionLabel}>{option.label}</span>
          <span className={css.optionMeta}>{option.meta}</span>
        </span>
      ) : option.label;
      const item: MenuItem = { id: option.value, label };
      if (option.disabled === true) item.disabled = true;
      if (option.icon !== undefined) item.icon = option.icon;
      if (option.danger === true) item.danger = true;
      return item;
    });
  }, [options, query, searchable]);

  const handleTriggerKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || open) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
    }
  };

  return (
    <Menu
      open={open && !disabled}
      portal
      compact
      autoFocus
      minWidthFromAnchor
      maxVisibleRows={maxVisibleRows ?? (searchable ? 9 : undefined)}
      align={align}
      anchorRef={triggerRef}
      returnFocus={() => triggerRef.current}
      selectedId={value}
      items={items}
      search={searchable ? {
        label: searchPlaceholder ?? (locale === "en" ? "Search..." : "搜索…"),
        clearLabel: locale === "en" ? "Clear" : "清除",
        value: query,
        onChange: setQuery,
        emptyMessage: emptyText ?? (locale === "en" ? "No matching options" : "没有匹配项"),
      } : undefined}
      onSelect={(next) => {
        onChange(next);
        setQuery("");
        setOpen(false);
      }}
      onClose={() => {
        setQuery("");
        setOpen(false);
      }}
      className={cx(css.anchor, className)}
      anchor={(
        <button
          ref={triggerRef}
          type="button"
          id={triggerId}
          className={cx(css.trigger, open && css.open)}
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          onClick={() => {
            if (!disabled) {
              setOpen((prev) => {
                if (prev) setQuery("");
                return !prev;
              });
            }
          }}
          onKeyDown={handleTriggerKeyDown}
        >
          {prefix != null && <span className={css.prefix}>{prefix}</span>}
          <span className={cx(css.label, !selected && css.placeholder)}>
            {selected ? selected.label : resolvedPlaceholder}
          </span>
          <span className={cx(css.chevron, open && css.chevronOpen)} aria-hidden="true">
            <ChevronDown size={14} />
          </span>
        </button>
      )}
    />
  );
}
