export declare function resolveProductPreview(product: unknown): string;
export declare function syncProductAttachment(
  product: unknown,
  oldProduct?: unknown,
  targetSessionId?: string | null,
): string | null;
export declare function removeProductAttachment(
  productId: string,
  targetSessionId?: string | null,
): void;
