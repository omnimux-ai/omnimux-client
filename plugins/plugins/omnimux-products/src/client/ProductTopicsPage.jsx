import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Button, DropdownSelect, EmptyState, IconButton, InputField, ModalDialog, PageHeader, SearchField, Tabs } from 'dsh-ui-kit'
import { BackIcon, PlusIcon } from './icons.jsx'
import { useProductTopics } from './useProductTopics.js'

const ALL = 'all'
const TERMS = 'keywords'
const HISTORY = 'history'
const TERM_LIMIT = 120
const GOAL_LIMIT = 600

function publicUrl(value) {
  if (!value) return null
  try {
    const url = new URL(value)
    return (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password ? url.href : null
  } catch {
    return null
  }
}

function keywordSource(t, source) {
  switch (source) {
    case 'manual': return t('topics.sourceManual')
    case 'search': return t('topics.sourceSearch')
    case 'product': return t('topics.sourceProduct')
    default: return t('topics.sourceUnknown')
  }
}

function KeywordSource({ t, item }) {
  const label = keywordSource(t, item.source)
  const href = publicUrl(item.url)
  return href ? <a href={href} target="_blank" rel="noopener noreferrer">{label}</a> : label
}

function KeywordTable({ t, keywords, writable, onRelated, onEdit, onArchive }) {
  return (
    <table className="omnimux-products-topics-table" role="table">
      <thead role="rowgroup">
        <tr role="row">
          {['keywords', 'source', 'usage', 'adoptions', 'actions'].map((key) => (
            <th key={key} scope="col" role="columnheader">{t(`topics.${key}`)}</th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup">
        {keywords.map((item) => (
          <tr key={item.id} role="row">
            <td role="cell">
              <Button
                variant="ghost"
                size="xs"
                className="omnimux-products-topics-term"
                aria-label={t('topics.relatedNamed').replace('{term}', () => item.term)}
                onClick={() => onRelated(item.id)}
              >{item.term}</Button>
            </td>
            <td role="cell"><KeywordSource t={t} item={item} /></td>
            <td role="cell" data-caption={t('topics.usage')}>{item.uses}</td>
            <td role="cell" data-caption={t('topics.adoptions')}>{item.adoptions}</td>
            <td role="cell">
              <div className="omnimux-products-topics-actions">
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!writable}
                  aria-label={t('topics.editKeywordNamed').replace('{term}', () => item.term)}
                  onClick={() => onEdit(item)}
                >{t('topics.edit')}</Button>
                <Button
                  variant="ghost"
                  size="xs"
                  disabled={!writable}
                  aria-label={t(item.archived ? 'topics.restoreNamed' : 'topics.archiveNamed').replace('{term}', () => item.term)}
                  onClick={() => onArchive(item)}
                >{t(item.archived ? 'topics.restore' : 'topics.archive')}</Button>
              </div>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function TopicCard({ t, item, keywords, writable, onRelated, onAdopt }) {
  const date = item.createdAt ? new Date(item.createdAt) : null
  const hasDate = date && Number.isFinite(date.getTime())
  const adoptionKey = item.adopted ? 'topics.revoke' : 'topics.adopt'
  return (
    <article className="omnimux-products-topics-card">
      <div className="omnimux-products-topics-card-head">
        <h2>{item.title}</h2>
        <div className="omnimux-products-topics-actions">
          {item.adopted ? <span className="omnimux-products-topics-adopted">{t('topics.adopted')}</span> : null}
          <Button
            variant="secondary"
            size="xs"
            disabled={!writable}
            aria-label={t(`${adoptionKey}Named`).replace('{title}', () => item.title)}
            onClick={() => onAdopt(item)}
          >{t(adoptionKey)}</Button>
        </div>
      </div>
      {item.idea ? <p>{item.idea}</p> : null}
      <div className="omnimux-products-topics-meta">
        {item.keywordIds.map((id) => {
          const word = keywords.get(id)
          return word ? (
            <Button
              key={id}
              variant="secondary"
              size="xs"
              title={word.archived ? t('topics.archived') : undefined}
              onClick={() => onRelated(id)}
            >{word.term}</Button>
          ) : null
        })}
        {hasDate ? <time dateTime={date.toISOString()}>{date.toLocaleDateString()}</time> : null}
      </div>
      <TopicDetails t={t} item={item} keywords={keywords} />
    </article>
  )
}

function TopicDetails({ t, item, keywords }) {
  const details = ['audience', 'hook', 'demo'].filter((key) => item[key])
  if (!details.length) return null
  return (
    <details className="omnimux-products-topics-details">
      <summary>{t('topics.details')}</summary>
      <dl>
        {details.map((key) => (
          <div key={key}>
            <dt>{t(`topics.${key}`)}</dt>
            <dd>{item[key]}</dd>
          </div>
        ))}
        {keywords && item.sources.map(({ keywordId, url }) => {
          const href = publicUrl(url)
          return href ? (
            <div key={keywordId + href}>
              <dt>{t('topics.source')}</dt>
              <dd><a href={href} target="_blank" rel="noopener noreferrer">{keywords.get(keywordId)?.term} ({new URL(href).hostname})</a></dd>
            </div>
          ) : null
        })}
      </dl>
    </details>
  )
}

function KeywordEditor({ t, item, onClose, submit, writable, busy }) {
  const formId = useId()
  const [term, setTerm] = useState(item?.term ?? '')
  const [error, setError] = useState('')
  const canSave = writable && term.trim() && term.trim() !== item?.term
  async function save(event) {
    event.preventDefault()
    if (!canSave) return
    setError('')
    const result = await submit({
      action: 'keyword',
      term: term.trim(),
      ...(item ? { keywordId: item.id, expectedRevision: item.revision } : {}),
    })
    if (!result) return
    if (result.error) setError(result.error)
    else onClose()
  }
  return (
    <ModalDialog
      open
      size="sm"
      title={t(item ? 'topics.editKeyword' : 'topics.addKeyword')}
      onClose={() => { if (!busy) onClose() }}
      closeLabel={t('topics.close')}
      footer={(
        <div className="omnimux-products-topics-actions">
          <Button variant="outline" onClick={onClose} disabled={busy}>{t('topics.cancel')}</Button>
          <Button variant="primary" type="submit" form={formId} loading={busy} disabled={!canSave}>{t('topics.save')}</Button>
        </div>
      )}
    >
      <form id={formId} className="omnimux-products-topics-dialog" onSubmit={save}>
        <InputField label={t('topics.keywords')} value={term} maxLength={TERM_LIMIT} required onChange={(event) => setTerm(event.target.value)} disabled={busy} error={error ? t(error) : undefined} />
      </form>
    </ModalDialog>
  )
}

function DirectionRequest({ t, action, retryRef, submit, onClose, onGenerated, cancelOperation, busy, writable }) {
  const formId = useId()
  const [brief, setBrief] = useState('')
  const [count, setCount] = useState(5)
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState(null)
  const [research, setResearch] = useState(null)
  const [preview, setPreview] = useState(null)
  const isResearch = action === 'research'
  const label = t(isResearch ? 'topics.research' : 'topics.generate')
  const close = () => {
    if (busy) cancelOperation()
    onClose()
  }
  async function run(event) {
    event.preventDefault()
    if (!writable || !brief.trim()) return
    const draft = { action, brief: brief.trim(), ...(isResearch ? {} : { count, offline }) }
    const key = JSON.stringify(draft)
    const requestId = retryRef.current?.key === key ? retryRef.current.requestId : globalThis.crypto.randomUUID()
    retryRef.current = { key, requestId }
    setError(null)
    const result = await submit({ ...draft, requestId })
    if (!result) return
    if (result.error) {
      setError(result)
      if (result.preview) setPreview(result.preview)
      return
    }
    retryRef.current = null
    if (isResearch) setResearch(result)
    else onGenerated()
  }
  return (
    <ModalDialog
      open
      title={label}
      onClose={close}
      closeLabel={t('topics.close')}
      footer={(
        <div className="omnimux-products-topics-actions">
          {research ? <Button onClick={close}>{t('topics.close')}</Button> : <>
            <Button variant="outline" onClick={close}>{t('topics.cancel')}</Button>
            <Button variant="primary" type="submit" form={formId} disabled={!writable || !brief.trim()} loading={busy}>{error ? t('topics.retry') : label}</Button>
          </>}
        </div>
      )}
    >
      {research ? (
        <div className="omnimux-products-topics-dialog">
          <div className="omnimux-products-topics-research">{research.research}</div>
          {research.sources?.length ? (
            <ul aria-label={t('topics.researchSources')} className="omnimux-products-topics-sources">
              {research.sources.map((source, index) => {
                const href = publicUrl(source.url)
                return href ? <li key={`${href}:${index}`}><a href={href} target="_blank" rel="noopener noreferrer">{source.title}</a></li> : null
              })}
            </ul>
          ) : null}
        </div>
      ) : (
        <form id={formId} className="omnimux-products-topics-dialog" onSubmit={run}>
          <label className="omnimux-products-topics-goal">
            {t('topics.goal')}
            <textarea value={brief} maxLength={GOAL_LIMIT} placeholder={t('topics.goalPlaceholder')} onChange={(event) => setBrief(event.target.value)} required disabled={busy} rows={4} />
          </label>
          {!isResearch ? (
            <div className="omnimux-products-topics-request-options">
              <InputField type="number" label={t('topics.count')} min={1} max={5} value={count} required disabled={busy} onChange={(event) => setCount(Number(event.target.value))} />
              <label>
                <input type="checkbox" checked={offline} disabled={busy} onChange={(event) => setOffline(event.target.checked)} />
                {t('topics.offline')}
              </label>
            </div>
          ) : null}
          {error ? (
            <div className="omnimux-products-topics-error" role="alert">
              <strong>{t(error.error)}</strong>
              {error.detail ? <p>{error.detail}</p> : null}
            </div>
          ) : null}
          {preview ? (
            <ol className="omnimux-products-topics-preview">
              {preview.map((item, index) => (
                <li key={index}>
                  <strong>{item.title}</strong>
                  <p>{item.idea}</p>
                  <TopicDetails t={t} item={item} />
                </li>
              ))}
            </ol>
          ) : null}
        </form>
      )}
    </ModalDialog>
  )
}

export function ProductTopicsPage({ t, product, onLeave }) {
  const { snapshot, loading, loadError, operation, refresh, submit, cancelOperation } = useProductTopics(product.id)
  const [tab, setTab] = useState(TERMS)
  const [query, setQuery] = useState('')
  const [archiveFilter, setArchiveFilter] = useState('active')
  const [adoptedFilter, setAdoptedFilter] = useState(ALL)
  const [relatedId, setRelatedId] = useState('')
  const [dialog, setDialog] = useState(null)
  const [error, setError] = useState('')
  const titleRef = useRef(null)
  const retryRef = useRef(null)
  const adoptRetry = useRef(null)

  useLayoutEffect(() => { titleRef.current?.focus({ preventScroll: true }) }, [])

  const keywords = snapshot?.keywords ?? []
  const topics = snapshot?.topics ?? []
  const keywordsById = new Map(keywords.map((item) => [item.id, item]))
  const related = keywordsById.get(relatedId)
  const writable = Boolean(snapshot && !loading && !loadError && !operation)
  const inKeywords = tab === TERMS
  const visibleKeywords = keywords.filter((item) =>
    (archiveFilter === ALL || item.archived === (archiveFilter === 'archived'))
    && item.term.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  )
  const visibleTopics = topics.filter((item) =>
    (!related || item.keywordIds.includes(related.id)) && (adoptedFilter === ALL || item.adopted),
  )
  const showArchiveFilter = archiveFilter !== 'active' || keywords.some((item) => item.archived)
  const regularOptions = [{ value: ALL, label: t('topics.filterAll') }]
  const keywordOptions = regularOptions.concat(keywords.map((item) => ({ value: item.id, label: item.term })))
  const showKeywordFilters = keywords.length > 0
  const filterKeyword = (id) => setRelatedId(id === ALL ? '' : id)
  const showRelated = (id) => {
    setRelatedId(id)
    setAdoptedFilter(ALL)
    setTab(HISTORY)
  }
  const closeDialog = () => setDialog(null)
  const showGenerated = () => {
    setRelatedId('')
    setAdoptedFilter(ALL)
    closeDialog()
  }
  const edit = (item) => setDialog({ action: 'keyword', item })
  const directions = (action) => setDialog({ action })
  const setVisibleTab = (id) => {
    setError('')
    setTab(id)
  }

  async function change(body) {
    if (!writable) return
    setError('')
    const result = await submit(body)
    if (result?.error) setError(result.error)
    return result
  }

  function archive(item) {
    void change({ action: 'keyword', keywordId: item.id, term: item.term, archived: !item.archived, expectedRevision: item.revision })
  }

  async function adopt(item) {
    const key = `${item.id}:${item.revision}:${item.adopted}`
    const requestId = adoptRetry.current?.key === key ? adoptRetry.current.requestId : globalThis.crypto.randomUUID()
    adoptRetry.current = { key, requestId }
    const result = await change({ action: 'adopt', topicId: item.id, adopted: !item.adopted, expectedRevision: item.revision, requestId })
    if (result?.ok) adoptRetry.current = null
  }

  const emptyKeywordKey = query.trim() ? 'topics.noMatch' : archiveFilter === 'archived' ? 'topics.noArchived' : 'topics.none'
  const emptyTopicKey = adoptedFilter !== ALL ? 'topics.noAdopted' : related ? 'topics.noRelated' : 'topics.noTopics'

  return (
    <section className="omnimux-products-subscreen omnimux-products-topics-view" data-window-drag-exclude aria-label={t('topics.openFor').replace('{name}', () => product.name)}>
      <PageHeader
        title={<h1 ref={titleRef} tabIndex={-1} className="omnimux-products-topics-title">{t('topics.title')}</h1>}
        onRefresh={snapshot ? () => refresh() : undefined}
        refreshing={loading || Boolean(operation)}
        breadcrumb={(
          <div className="omnimux-products-back-path">
            <IconButton variant="ghost" size="sm" aria-label={t('page.back')} title={t('page.back')} onClick={onLeave}><BackIcon size={16} /></IconButton>
            <Button variant="ghost" size="xs" onClick={onLeave}>{t('nav')}</Button>
            <span className="omnimux-products-back-sep" aria-hidden="true">/</span>
            <span className="omnimux-products-back-current" aria-current="page">{product.name}</span>
          </div>
        )}
      />
      <div className="omnimux-products-topics-scroll">
        <div className="omnimux-products-topics-toolbar">
          <Tabs variant="pill" size="sm" aria-label={t('topics.title')} items={[{ id: TERMS, label: t('topics.keywords') }, { id: HISTORY, label: t('topics.history') }]} activeId={tab} onChange={setVisibleTab} />
          {snapshot ? (
            <div className="omnimux-products-topics-actions">
              {inKeywords && showKeywordFilters ? (
                <Button variant="primary" size="sm" leadingIcon={<PlusIcon size={14} />} disabled={!writable} onClick={() => edit(null)}>{t('topics.addKeyword')}</Button>
              ) : !inKeywords ? (
                <>
                  <Button variant="secondary" size="sm" disabled={!writable} onClick={() => directions('research')}>{t('topics.research')}</Button>
                  <Button variant="primary" size="sm" disabled={!writable} onClick={() => directions('generate')}>{t('topics.generate')}</Button>
                </>
              ) : null}
            </div>
          ) : null}
        </div>

        {loadError ? (
          <div className="omnimux-products-topics-notice" role="alert">
            <p>{t(loadError)}</p>
            <Button variant="secondary" size="sm" onClick={() => { void refresh() }}>{t('topics.retry')}</Button>
          </div>
        ) : null}
        {error ? (
          <div className="omnimux-products-topics-notice" role="alert">
            <p>{t(error)}</p>
            {error === 'topics.conflict' ? <Button variant="secondary" size="sm" onClick={() => { setError(''); void refresh() }}>{t('topics.retry')}</Button> : null}
          </div>
        ) : null}

        {!snapshot && loading ? (
          <div className="omnimux-products-topics-loading" role="status">{t('topics.loading')}</div>
        ) : snapshot ? inKeywords ? (
          <>
            {showKeywordFilters ? (
              <div className="omnimux-products-topics-filters">
                <SearchField value={query} placeholder={t('topics.search')} aria-label={t('topics.search')} onValueChange={setQuery} />
                {showArchiveFilter ? <DropdownSelect
                  value={archiveFilter}
                  aria-label={t('topics.filterArchive')}
                  options={regularOptions.concat([{ value: 'active', label: t('topics.active') }, { value: 'archived', label: t('topics.archived') }])}
                  onChange={setArchiveFilter}
                /> : null}
              </div>
            ) : null}
            {visibleKeywords.length ? (
              <KeywordTable t={t} keywords={visibleKeywords} writable={writable} onRelated={showRelated} onEdit={edit} onArchive={archive} />
            ) : (
              <EmptyState
                title={t(emptyKeywordKey)}
                description={!showKeywordFilters ? t('topics.emptyHint') : undefined}
                action={!showKeywordFilters ? <Button variant="primary" size="sm" disabled={!writable} onClick={() => edit(null)}>{t('topics.addKeyword')}</Button> : null}
              />
            )}
          </>
        ) : (
          <>
            {showKeywordFilters || topics.length > 0 || adoptedFilter !== ALL ? (
              <div className="omnimux-products-topics-filters">
                {showKeywordFilters ? (
                  <div className="omnimux-products-topics-filter">
                    <span>{t('topics.keywords')}</span>
                    <DropdownSelect value={related?.id ?? ALL} options={keywordOptions} onChange={filterKeyword} searchable aria-label={t('topics.filterKeyword')} />
                  </div>
                ) : null}
                {topics.length > 0 || adoptedFilter !== ALL ? (
                  <div className="omnimux-products-topics-filter">
                    <span>{t('topics.adoptions')}</span>
                    <DropdownSelect
                      value={adoptedFilter}
                      options={regularOptions.concat([{ value: 'adopted', label: t('topics.adopted') }])}
                      onChange={setAdoptedFilter}
                      aria-label={t('topics.filterAdoption')}
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            {related ? (
              <div className="omnimux-products-topics-related">
                <div>
                  <h2>{related.term}</h2>
                  <div className="omnimux-products-topics-meta">
                    <KeywordSource t={t} item={related} />
                    {related.archived ? <span>{t('topics.archived')}</span> : null}
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => { setRelatedId(''); setAdoptedFilter(ALL) }}>{t('topics.allTopics')}</Button>
              </div>
            ) : null}
            {visibleTopics.length ? (
              <div className="omnimux-products-topics-list">
                {visibleTopics.map((item) => (
                  <TopicCard key={item.id} t={t} item={item} keywords={keywordsById} writable={writable} onRelated={showRelated} onAdopt={adopt} />
                ))}
              </div>
            ) : <EmptyState title={t(emptyTopicKey)} description={!related && adoptedFilter === ALL ? t('topics.noTopicsHint') : undefined} />}
          </>
        ) : null}
      </div>
      {dialog?.action === 'keyword' ? (
        <KeywordEditor t={t} item={dialog.item} submit={submit} onClose={closeDialog} writable={writable} busy={operation === 'keyword'} />
      ) : dialog ? (
        <DirectionRequest t={t} action={dialog.action} retryRef={retryRef} submit={submit} onClose={closeDialog} onGenerated={showGenerated} cancelOperation={cancelOperation} writable={writable} busy={operation === dialog.action} />
      ) : null}
    </section>
  )
}
