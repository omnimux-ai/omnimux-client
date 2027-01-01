import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, ConfirmModal } from 'dsh-ui-kit'
import {
  ChatIcon,
  CreateProductMenu,
  ProductGrid,
  createProduct,
  deleteProduct,
  deliverProductReference,
  getProductForEdit,
  getState,
  injectProductsStyles,
  pickPath,
  retryImportJob,
  updateProduct,
} from 'omnimux-products/ui'
import { useFormFilePicker } from './use-form-file-picker.js'

const POLL_MS = 5000
const IMPORT_POLL_MS = 1500

/** 列表视图：默认视图，也是表单保存 / 返回后的落点。 */
const LIST_VIEW = Object.freeze({ name: 'list' })

function messageOf(result, t) {
  if (result.body?.error === 'name-conflict') return t('error.nameConflict')
  return String(result.body?.message || result.body?.error || `HTTP ${String(result.status)}` || t('error.generic'))
}

function errText(caught) {
  return caught instanceof Error ? caught.message : String(caught)
}

/**
 * 归一化形态：只认 `digital`，其余一律实物。菜单的选择、列表行的形态、取回的完整
 * 记录共用同一口径，二级页拿到的永远是这两种之一。
 */
function normalizedKind(value) {
  return value === 'digital' ? 'digital' : 'physical'
}

/**
 * 资产库「产品库」Tab 的内容区。
 *
 * 二级视图分为产品表单和关键词与选题管理，列表保持挂载。
 * 二级页是**同一 Tab 内的覆盖层**（`position:absolute; inset:0`），不是弹窗，也不再
 * 跳去另一个工作台 Tab —— 因此「返回」回到的就是用户点进来的这个产品库列表，
 * 而不是另一个页面里的同名列表。
 *
 * 列表常驻挂载：切到二级页不卸载列表，返回时筛选、搜索与滚动位置完好。
 * 产品表单、卡片及链接解析来自 `omnimux-products/ui`，卡片复用资产库本地网格的样式。
 *
 * @param {{
 *   t: (key: string) => string,
 *   visible?: boolean,
 *   query?: string,
 *   kindTab?: string,
 *   intent?: { mode: 'create' | 'edit', kind?: string, productId?: string | null, nonce?: number } | null,
 *   onOpenConversation?: () => void,
 * }} props
 */
export function ProductTab(props) {
  const { t, visible = true, query = '', kindTab = 'all', intent = null, onViewChange, onOpenConversation } = props

  useEffect(() => { injectProductsStyles() }, [])

  const [products, setProducts] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [view, setView] = useState(LIST_VIEW)
  const [formBusy, setFormBusy] = useState(false)
  const [formError, setFormError] = useState('')
  const [pendingRemove, setPendingRemove] = useState(null)
  const [selectedIds, setSelectedIds] = useState(() => new Set())

  const editRequest = useRef(0)
  const lastSnapshot = useRef(null)
  const activeRefresh = useRef(null)
  useEffect(() => () => {
    editRequest.current += 1
    activeRefresh.current = null
  }, [])

  const refreshState = useCallback(async () => {
    // Showing the tab or completing a write supersedes an earlier poll.
    const request = Symbol()
    activeRefresh.current = request
    try {
      // Cover availability can change on disk without a product revision change.
      const res = await getState()
      if (activeRefresh.current !== request) return
      if (res.ok && Array.isArray(res.body?.products)) {
        const snapshot = JSON.stringify(res.body.products)
        if (snapshot !== lastSnapshot.current) {
          lastSnapshot.current = snapshot
          setProducts(res.body.products)
        }
        setError('')
      } else if (!res.ok) {
        setError(messageOf(res, t))
      }
    } catch (caught) {
      if (activeRefresh.current === request) setError(errText(caught))
    } finally {
      if (activeRefresh.current === request) activeRefresh.current = null
    }
  }, [t])

  const hasImporting = useMemo(
    () => products.some((p) => p?.status === 'importing'),
    [products],
  )

  useEffect(() => {
    if (!visible) return undefined
    const poll = () => {
      if (!activeRefresh.current) void refreshState()
    }
    void refreshState()
    const timer = setInterval(poll, hasImporting ? IMPORT_POLL_MS : POLL_MS)
    return () => { clearInterval(timer) }
  }, [visible, refreshState, hasImporting])

  const handleCreate = useCallback((kind) => {
    editRequest.current += 1
    setFormError('')
    setView({ name: 'form', mode: 'create', kind: normalizedKind(kind), product: null })
  }, [])

  const handleOpenProduct = useCallback(async (product) => {
    const request = ++editRequest.current
    setBusy(true)
    setError('')
    setFormError('')
    try {
      const result = await getProductForEdit(product.id)
      if (request !== editRequest.current) return
      const fresh = result.body?.product
      if (!result.ok || !fresh) {
        // 取数失败留在列表视图 + 错误条，绝不进入空白二级页。
        setError(messageOf(result, t))
        return
      }
      // 形态以取回的完整记录为准，列表行只做兜底：卡片点开的落点必须与产品自身
      // 的持久化形态一致，而不是跟当前筛选页签走。
      setView({
        name: 'form',
        mode: 'edit',
        kind: normalizedKind(fresh.kind || product.kind),
        product: fresh,
      })
    } catch (caught) {
      if (request === editRequest.current) setError(errText(caught))
    } finally {
      if (request === editRequest.current) setBusy(false)
    }
  }, [t])

  const openTopics = useCallback((product, trigger) => {
    editRequest.current += 1
    setBusy(false)
    setView({ name: 'topics', product, trigger })
  }, [])

  const leaveForm = useCallback(() => {
    editRequest.current += 1
    setFormBusy(false)
    setFormError('')
    setView(LIST_VIEW)
  }, [])

  /**
   * 宿主（资产库动作行 / 产品选择器 / Agent 自动跟随）送来的开页意图。
   * 只在 nonce 变化时执行一次：同一产品连点两次也要重新展开二级页。
   */
  const lastIntentNonce = useRef(null)
  useEffect(() => {
    if (!intent || intent.nonce === lastIntentNonce.current) return
    lastIntentNonce.current = intent.nonce ?? null
    if (intent.mode === 'create') {
      handleCreate(intent.kind)
    } else if (intent.mode === 'edit' && intent.productId) {
      void handleOpenProduct({ id: intent.productId, kind: intent.kind })
    }
  }, [intent, handleCreate, handleOpenProduct])

  /**
   * 保存并回列表。返回 `true` 表示已落库，调用方据此决定是否离开。
   * @param {Record<string, unknown>} data
   * @returns {Promise<boolean>}
   */
  const handleSubmitForm = useCallback(async (data) => {
    const productId = view.mode === 'edit' ? view.product?.id : null
    setFormBusy(true)
    setFormError('')
    try {
      const result = productId ? await updateProduct(productId, data) : await createProduct(data)
      if (!result.ok) {
        setFormError(messageOf(result, t))
        return false
      }
      await refreshState()
      setView(LIST_VIEW)
      return true
    } catch (caught) {
      setFormError(errText(caught))
      return false
    } finally {
      setFormBusy(false)
    }
  }, [view, t, refreshState])

  const handlePick = useFormFilePicker({
    active: visible && view.name === 'form',
    owner: view,
    pickPath,
    t,
    setFormError,
  })

  const handleConfirmDelete = () => {
    if (!pendingRemove) return
    const ids = pendingRemove.ids || (pendingRemove.product ? [pendingRemove.product.id] : [])
    setBusy(true)
    Promise.all(ids.map((id) => deleteProduct(id))).then((results) => {
      const failed = results.find((r) => !r.ok)
      if (failed) {
        setError(messageOf(failed, t))
        return
      }
      setSelectedIds((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
      setPendingRemove(null)
      return refreshState()
    }).catch((caught) => {
      setError(errText(caught))
    }).finally(() => {
      setBusy(false)
    })
  }

  const toggleSelect = (product) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(product.id)) next.delete(product.id)
      else next.add(product.id)
      return next
    })
  }

  const keyword = query.trim().toLowerCase()
  const visibleProducts = useMemo(() => {
    if (kindTab === 'all' && !keyword) return products
    return products.filter((product) => {
      if (kindTab !== 'all' && (product.kind || 'physical') !== kindTab) return false
      if (!keyword) return true
      const hay = `${product.name}\n${product.handle}\n${product.selling_points}\n${product.brand}\n${product.sku}\n${product.link}\n${(product.categories || []).join('\n')}`.toLowerCase()
      return hay.includes(keyword)
    })
  }, [products, kindTab, keyword])

  /**
   * 二级页由资产库 Stage 根渲染（铺满整个区域），本组件只上报「现在该显示什么」。
   * 每次渲染重建一次视图描述：表单的提交/离开/取文件都闭包在最新状态上。
   */
  useEffect(() => {
    if (!onViewChange) return
    onViewChange(view.name === 'form'
      ? {
          name: 'form',
          kind: view.kind,
          mode: view.mode,
          product: view.product,
          error: formError,
          saving: formBusy,
          onSubmit: handleSubmitForm,
          onLeave: leaveForm,
          onPick: handlePick,
        }
      : view.name === 'topics'
          ? { ...view, onLeave: leaveForm }
          : null)
  }, [view, formError, formBusy, onViewChange, handleSubmitForm, leaveForm, handlePick])

  const handleRetryImport = useCallback(async (product) => {
    if (!product?.id) return
    setError('')
    try {
      const result = await retryImportJob(product.id)
      if (!result.ok) {
        setError(messageOf(result, t))
        return
      }
      await refreshState()
    } catch (caught) {
      setError(errText(caught))
    }
  }, [refreshState, t])

  const handleDeleteSingle = useCallback(async (product) => {
    if (!product?.id) return
    setError('')
    try {
      const result = await deleteProduct(product.id)
      if (!result.ok) {
        setError(messageOf(result, t))
        return
      }
      setSelectedIds((prev) => {
        if (!prev.has(product.id)) return prev
        const next = new Set(prev)
        next.delete(product.id)
        return next
      })
      await refreshState()
    } catch (caught) {
      setError(errText(caught))
    }
  }, [refreshState, t])

  const onOpen = view.name !== 'list'
    ? null
    : (product) => {
        if (product?.status === 'importing' || product?.status === 'import_failed') return
        void handleOpenProduct(product)
      }

  return (
    <div className="omnimux-products-list-view omnimux-assets-product-tab">
      {error ? (
        <div className="omnimux-products-error" role="alert">{error}</div>
      ) : null}

      <ProductGrid
        t={t}
        products={visibleProducts}
        emptyLabel={keyword ? t('empty.noMatch') : t('empty.all')}
        showEmptyAction={!keyword}
        emptyAction={<CreateProductMenu t={t} onSelect={handleCreate} />}
        onOpen={onOpen}
        onOpenTopics={view.name === 'list' ? openTopics : undefined}
        onAddToChat={(product) => deliverProductReference(product)}
        onRetryImport={handleRetryImport}
        onDeleteProduct={handleDeleteSingle}
        selectedIds={selectedIds}
        onToggleSelect={toggleSelect}
      />

      {selectedIds.size > 0 ? (
        <div className="omnimux-products-selection">
          <span>{t('select.count').replace('{n}', String(selectedIds.size))}</span>
          <div className="omnimux-products-selection-actions">
            <Button variant="ghost" size="sm" onClick={() => { setSelectedIds(new Set()) }}>
              {t('select.clear')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<ChatIcon size={13} />}
              onClick={async () => {
                const chosen = products.filter((p) => selectedIds.has(p.id))
                for (const product of chosen) await deliverProductReference(product)
                setSelectedIds(new Set())
                onOpenConversation?.()
              }}
            >
              {t('add.chatButton')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                const chosen = products.filter((p) => selectedIds.has(p.id))
                if (chosen.length === 0) return
                setPendingRemove({
                  ids: chosen.map((p) => p.id),
                  names: chosen.map((p) => p.name),
                  isBatch: chosen.length > 1,
                })
              }}
            >
              {t('select.delete').replace('{n}', () => String(selectedIds.size))}
            </Button>
          </div>
        </div>
      ) : null}

      {pendingRemove ? (() => {
        const isBatch = Array.isArray(pendingRemove.ids)
          ? pendingRemove.ids.length > 1
          : Boolean(pendingRemove.isBatch)
        const firstName = String(pendingRemove.names[0] ?? '')
        const countStr = String(pendingRemove.ids.length)
        const batchHint = t('remove.hintBatch')
        const singleHint = t('remove.hintSingle')
        const message = isBatch
          ? (batchHint && batchHint !== 'remove.hintBatch'
              ? batchHint.replace('{n}', () => countStr)
              : t('remove.hint'))
          : (firstName
              ? (singleHint && singleHint !== 'remove.hintSingle'
                  ? singleHint.replace('{name}', () => firstName)
                  : `${t('remove.hint')}（关联资产：${firstName}）`)
              : t('remove.hint'))
        return (
          <ConfirmModal
            open
            onClose={() => setPendingRemove(null)}
            title={
              isBatch
                ? t('select.removeTitle').replace('{n}', () => countStr)
                : t('remove.title').replace('{name}', () => firstName)
            }
            message={message}
            confirmLabel={t('remove.confirm')}
            cancelLabel={t('remove.cancel')}
            confirmVariant="danger"
            confirmLoading={busy}
            onConfirm={handleConfirmDelete}
          />
        )
      })() : null}
    </div>
  )
}
