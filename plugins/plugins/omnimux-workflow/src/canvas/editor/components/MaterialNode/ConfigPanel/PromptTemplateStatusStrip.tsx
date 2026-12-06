import React, { memo } from 'react';
import { AlertTriangle, Check, PenLine, Unlink } from 'lucide-react';
import {
  formatSlottedPromptIssue,
  type SlottedPromptPlaceholderToken,
  type SlottedPromptValidationResult,
} from '../../../../../shared/validation/promptTemplate.ts';
import { useT } from '../../../../i18n';

export interface PromptTemplateStatusStripProps {
  validation?: SlottedPromptValidationResult | null;
  localPlaceholders?: ReadonlyArray<SlottedPromptPlaceholderToken>;
  locale: 'zh' | 'en';
  disabled?: boolean;
  onSelectPlaceholder?: (start: number, end: number) => void;
}

function matchLocalPlaceholder(
  raw: string,
  occurrenceIndex: number,
  localPlaceholders: ReadonlyArray<SlottedPromptPlaceholderToken>,
): SlottedPromptPlaceholderToken | undefined {
  let seen = 0;
  for (const item of localPlaceholders) {
    if (item.raw === raw) {
      if (seen === occurrenceIndex) return item;
      seen += 1;
    }
  }
  return undefined;
}

const PromptTemplateStatusStrip: React.FC<PromptTemplateStatusStripProps> = ({
  validation,
  localPlaceholders = [],
  locale,
  disabled = false,
  onSelectPlaceholder,
}) => {
  const t = useT();
  if (!validation || !validation.hasTemplateSyntax) return null;

  const placeholderSeenCounts = new Map<string, number>();
  const seenBindingKeys = new Set<string>();

  return (
    <div className="wf-prompt-template-strip" data-testid="wf-prompt-template-strip">
      <div className="wf-prompt-template-chips">
        {validation.bindings.flatMap((binding, idx) => {
          const { token, bound, status } = binding;
          const bindingKey = `${token.mediaType}:${token.index}:${status}`;
          if (seenBindingKeys.has(bindingKey)) return [];
          seenBindingKeys.add(bindingKey);
          if (status === 'ok' && bound) {
            const labelText = bound.label?.trim() || `#${token.index}`;
            return [(
              <span
                key={`ref-${idx}-${token.start}`}
                className="wf-prompt-template-chip wf-prompt-template-chip--ok"
                data-testid="wf-prompt-template-chip"
                data-template-status="ok"
                title={`${token.canonicalTag} → ${labelText}`}
              >
                <Check size={11} aria-hidden="true" />
                <span>{token.canonicalTag}</span>
                <span className="wf-prompt-template-chip__arrow" aria-hidden="true">→</span>
                <span className="wf-prompt-template-chip__target">{labelText}</span>
              </span>
            )];
          }

          const relatedError = validation.errors.find(
            (err) => err.code === 'prompt_slot_out_of_range' && err.start === token.start,
          );
          const count = relatedError?.availableCount ?? 0;
          const statusLabel = status === 'invalid_index'
            ? t('panel.promptTemplate.invalidIndex')
            : count > 0
              ? t('panel.promptTemplate.outOfRange').replace('{count}', String(count))
              : t('panel.promptTemplate.missing');

          return [(
            <span
              key={`ref-${idx}-${token.start}`}
              className="wf-prompt-template-chip wf-prompt-template-chip--error"
              data-testid="wf-prompt-template-chip"
              data-template-status={status}
              title={relatedError ? formatSlottedPromptIssue(relatedError, locale) : token.raw}
            >
              <Unlink size={11} aria-hidden="true" />
              <span>{token.raw}</span>
              <span className="wf-prompt-template-chip__meta">{statusLabel}</span>
            </span>
          )];
        })}

        {validation.placeholders.map((placeholder, idx) => {
          const prevCount = placeholderSeenCounts.get(placeholder.raw) ?? 0;
          placeholderSeenCounts.set(placeholder.raw, prevCount + 1);
          const localMatch = matchLocalPlaceholder(placeholder.raw, prevCount, localPlaceholders);
          const jumpLabel = t('panel.promptTemplate.jumpToPlaceholder').replace('{raw}', placeholder.raw);

          if (localMatch && onSelectPlaceholder) {
            return (
              <button
                key={`ph-${idx}-${placeholder.start}`}
                type="button"
                className="wf-prompt-template-chip wf-prompt-template-chip--error wf-prompt-template-chip--clickable nodrag"
                data-testid="wf-prompt-placeholder-chip"
                data-placeholder-raw={placeholder.raw}
                disabled={disabled}
                title={jumpLabel}
                aria-label={jumpLabel}
                onClick={(event) => {
                  event.stopPropagation();
                  onSelectPlaceholder(localMatch.start, localMatch.end);
                }}
              >
                <span className="wf-prompt-template-chip__label">{placeholder.raw}</span>
                <span className="wf-prompt-template-chip__meta">{t('panel.promptTemplate.unfilled')}</span>
                <PenLine size={10} aria-hidden="true" />
              </button>
            );
          }

          return (
            <span
              key={`ph-${idx}-${placeholder.start}`}
              className="wf-prompt-template-chip wf-prompt-template-chip--error"
              data-testid="wf-prompt-placeholder-chip"
              data-placeholder-raw={placeholder.raw}
            >
              <span className="wf-prompt-template-chip__label">{placeholder.raw}</span>
              <span className="wf-prompt-template-chip__meta">{t('panel.promptTemplate.unfilled')}</span>
            </span>
          );
        })}
      </div>

      {validation.errors.length > 0 ? (
        <div
          className="wf-prompt-template-banner wf-prompt-template-banner--error"
          role="alert"
          data-testid="wf-prompt-template-errors"
        >
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{formatSlottedPromptIssue(validation.errors[0]!, locale)}</span>
        </div>
      ) : validation.warnings.length > 0 ? (
        <div
          className="wf-prompt-template-banner wf-prompt-template-banner--warning"
          role="status"
          data-testid="wf-prompt-template-warnings"
        >
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{formatSlottedPromptIssue(validation.warnings[0]!, locale)}</span>
        </div>
      ) : null}
    </div>
  );
};

export default memo(PromptTemplateStatusStrip);
