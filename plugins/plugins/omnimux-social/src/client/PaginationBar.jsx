import { Button, DropdownSelect } from 'dsh-ui-kit'

const DEFAULT_PAGE_SIZES = [10, 20, 50]

export function PaginationBar({
  total = 0,
  page = 1,
  pageSize = 20,
  pageSizes = DEFAULT_PAGE_SIZES,
  onPageChange,
  onPageSizeChange,
  t,
  dataScope = 'list',
}) {
  const safeTotal = Math.max(0, Number(total) || 0)
  const safePageSize = Math.max(1, Number(pageSize) || 20)
  const totalPages = Math.max(1, Math.ceil(safeTotal / safePageSize))
  const safePage = Math.max(1, Math.min(totalPages, Number(page) || 1))

  const minPageSize = Math.min(...pageSizes.map((s) => Number(s) || 20))
  if (safeTotal <= minPageSize && safeTotal <= safePageSize) return null

  const sizeOptions = pageSizes.map((size) => ({
    value: String(size),
    label: t('pageSizeOption').replace('{n}', String(size)),
  }))

  return (
    <div className="omnimux-social-pagination" data-pagination-scope={dataScope}>
      <span className="omnimux-social-subline" data-pagination-summary="true">
        {t('pageSummary')
          .replace('{page}', String(safePage))
          .replace('{pages}', String(totalPages))
          .replace('{total}', String(safeTotal))}
      </span>
      <div className="omnimux-social-row">
        {typeof onPageSizeChange === 'function' && (
          <DropdownSelect
            value={String(safePageSize)}
            options={sizeOptions}
            onChange={(val) => {
              const nextSize = Math.max(1, Number(val) || 20)
              onPageSizeChange(nextSize)
            }}
            aria-label={t('pageSizeLabel')}
          />
        )}
        <Button
          variant="outline"
          size="xs"
          disabled={safePage <= 1}
          data-page-action="prev"
          onClick={() => onPageChange?.(safePage - 1)}
        >
          {t('pagePrev')}
        </Button>
        <Button
          variant="outline"
          size="xs"
          disabled={safePage >= totalPages}
          data-page-action="next"
          onClick={() => onPageChange?.(safePage + 1)}
        >
          {t('pageNext')}
        </Button>
      </div>
    </div>
  )
}
