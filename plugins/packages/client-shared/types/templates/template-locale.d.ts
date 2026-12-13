export declare function isValidLanguageCode(code: unknown): boolean;
export declare function resolveTemplateLocale(
  locale?: string,
  t?: (key: string) => string,
): string;
export declare function isEnglishTemplateLocale(locale?: string): boolean;
export declare function resolveTemplateCopy(
  item: Record<string, unknown> | null | undefined,
  locale?: string,
): { title: string; prompt: string };
