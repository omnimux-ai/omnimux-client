import type { MouseEvent, ReactNode, Ref } from "react";
import { IconLoadingOutline16, IconSendOutline16, IconStopFill16 } from "../icons/compat-icons.tsx";
import { cssClass } from "../internal/cssClass.ts";
import { cx } from "../internal/cx.ts";
import "../motion/tokens.ts";
import "../theme/accent.ts";
import { L1_SURFACE_VALUE } from "../theme/materials.ts";
import css from "./ComposerCard.module.css";

export type ComposerPrimaryActionMode = "send" | "stop" | "sending";
export type ComposerCardSurface = "solid" | "glass";

export interface ComposerPrimaryAction {
  mode: ComposerPrimaryActionMode;
  label: string;
  disabled?: boolean | undefined;
  onClick?: (() => void) | undefined;
}

export interface ComposerCardProps {
  cardRef?: Ref<HTMLDivElement> | undefined;
  cardClassName?: string | undefined;
  toolbarClassName?: string | undefined;
  surface?: ComposerCardSurface | undefined;
  accessory?: ReactNode | undefined;
  leadingTools?: ReactNode | undefined;
  trailingTools?: ReactNode | undefined;
  primaryAction: ComposerPrimaryAction;
  onFocusRequest?: (() => void) | undefined;
  children: ReactNode;
}

const INTERACTIVE_TARGET_SELECTOR =
  'button, a, input, textarea, select, [role="button"], [contenteditable="true"]';

function findTargetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  const candidate = target as { closest?: unknown; parentElement?: Element | null };
  if (typeof candidate.closest === "function") return candidate as unknown as Element;
  return candidate.parentElement ?? null;
}

const CLASSES = {
  card: cssClass(css.card, "card"),
  glass: cssClass(css.glass, "glass"),
  accessory: cssClass(css.accessory, "accessory"),
  scroll: cssClass(css.scroll, "scroll"),
  row: cssClass(css.row, "row"),
  tools: cssClass(css.tools, "tools"),
  trailing: cssClass(css.trailing, "trailing"),
  primary: cssClass(css.primary, "primary"),
  icon: cssClass(css.icon, "icon"),
  spinner: cssClass(css.spinner, "spinner"),
  srOnly: cssClass(css.srOnly, "srOnly"),
};

/**
 * Floating elevated composer card aligned with the host conversation InputBar.
 * Uses `data-dsh-ui-kit-composer-card` so host single-session density hooks
 * targeting `[data-composer-card]` do not collide with custom plugin slots.
 */
export function ComposerCard({
  cardRef,
  cardClassName,
  toolbarClassName,
  surface = "solid",
  accessory,
  leadingTools,
  trailingTools,
  primaryAction,
  onFocusRequest,
  children,
}: ComposerCardProps) {
  const isSending = primaryAction.mode === "sending";
  const isStop = primaryAction.mode === "stop";
  const isDisabled = Boolean(primaryAction.disabled) || isSending;
  const isGlass = surface === "glass";

  function handleCardMouseDown(event: MouseEvent<HTMLDivElement>): void {
    if (!onFocusRequest) return;
    const el = findTargetElement(event.target);
    if (el?.closest(INTERACTIVE_TARGET_SELECTOR)) {
      return;
    }
    event.preventDefault();
    onFocusRequest();
  }

  return (
    <div
      ref={cardRef}
      className={cx(CLASSES.card, isGlass && CLASSES.glass, cardClassName)}
      data-dsh-ui-kit-composer-card=""
      data-omnimux-surface={isGlass ? L1_SURFACE_VALUE : undefined}
      onMouseDown={handleCardMouseDown}
    >
      {accessory != null ? <div className={CLASSES.accessory}>{accessory}</div> : null}
      <div className={CLASSES.scroll}>{children}</div>
      <div className={cx(CLASSES.row, toolbarClassName)}>
        <div className={CLASSES.tools}>{leadingTools}</div>
        <div className={CLASSES.trailing}>
          {trailingTools}
          <button
            type="button"
            className={CLASSES.primary}
            aria-label={primaryAction.label}
            title={primaryAction.label}
            data-composer-action={primaryAction.mode}
            data-sending={isSending ? "true" : undefined}
            aria-busy={isSending || undefined}
            disabled={isDisabled}
            onClick={() => {
              if (!isDisabled) primaryAction.onClick?.();
            }}
          >
            <span className={cx(CLASSES.icon, isSending && CLASSES.spinner)} aria-hidden="true">
              {isSending
                ? <IconLoadingOutline16 size={16} />
                : isStop
                  ? <IconStopFill16 size={14} />
                  : <IconSendOutline16 size={16} />}
            </span>
            {primaryAction.mode === "send"
              ? <span className={CLASSES.srOnly}>{primaryAction.label}</span>
              : null}
          </button>
        </div>
      </div>
    </div>
  );
}
