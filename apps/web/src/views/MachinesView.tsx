import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { MachineView, PublicUser } from '../types'
import { Button, Card, Empty, Field, Modal, PageHeader, StatusBadge, formatTime, shortId, useToast } from '../ui'
import {
  RUNTIME_BUCKETS,
  RUNTIME_FILTERS,
  RUNTIME_TONE,
  SORTS,
  daemonLabel,
  linkStates,
  matchesQuery,
  runtimeState,
  sortMachines,
  type ApprovalFilter,
  type RuntimeFilter,
  type SortKey,
} from '../machine-status'
import { MachineCard, MachineCardSkeleton, type DaemonAction } from './MachineCard'

/** Refresh cadence: fast while something is in flight, calm otherwise. */
const POLL_IDLE_MS = 15000
const POLL_BUSY_MS = 2000
const CLOCK_MS = 20000
const PREFS_KEY = 'dshgw.machines.prefs.v1'

interface Prefs {
  approval: ApprovalFilter
  runtime: RuntimeFilter
  sort: SortKey
}

const DEFAULT_PREFS: Prefs = { approval: 'all', runtime: 'all', sort: 'state' }

function loadPrefs(): Prefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_PREFS
    const p = JSON.parse(raw) as Partial<Prefs>
    return {
      approval: (['all', 'approved', 'pending', 'revoked'] as const).includes(p.approval as ApprovalFilter) ? (p.approval as ApprovalFilter) : 'all',
      runtime: RUNTIME_FILTERS.some((f) => f.value === p.runtime) ? (p.runtime as RuntimeFilter) : 'all',
      sort: SORTS.some((s) => s.value === p.sort) ? (p.sort as SortKey) : 'state',
    }
  } catch {
    return DEFAULT_PREFS
  }
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <line x1="16.5" y1="16.5" x2="21" y2="21" />
    </svg>
  )
}

export function MachinesView({ me, onOpenConsole }: { me: PublicUser; onOpenConsole: (m: MachineView) => void }) {
  const isAdmin = me.role !== 'user'
  const toast = useToast()
  const searchRef = useRef<HTMLInputElement>(null)

  const [machines, setMachines] = useState<MachineView[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ kind: 'revoke' | 'delete'; m: MachineView } | null>(null)
  const [edit, setEdit] = useState<{ m: MachineView; name: string } | null>(null)
  const [daemonConfirm, setDaemonConfirm] = useState<{ action: 'stop' | 'restart'; m: MachineView } | null>(null)

  const load = useCallback(async () => {
    setRefreshing(true)
    try {
      const r = await api.machines()
      setMachines(r.machines)
      setErr(null)
      const t = Date.now()
      setUpdatedAt(t)
      setNow(t)
    } catch (e) {
      setErr(String((e as Error).message ?? e))
    } finally {
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Any machine mid-action (`starting` is the gateway's umbrella for start/stop/
  // restart and for "up but not dialled in") settles in seconds — poll faster so
  // the card resolves without a manual refresh.
  const hasBusy = useMemo(() => (machines ?? []).some((m) => runtimeState(m).bucket === 'busy'), [machines])

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.hidden) return
      void load()
    }, hasBusy ? POLL_BUSY_MS : POLL_IDLE_MS)
    return () => clearInterval(timer)
  }, [hasBusy, load])

  // Come back to a truthful board: refetch on tab focus, and keep the relative
  // heartbeats ageing even when nothing is being refetched.
  useEffect(() => {
    const onVisible = () => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    const clock = setInterval(() => setNow(Date.now()), CLOCK_MS)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      clearInterval(clock)
    }
  }, [load])

  useEffect(() => {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    } catch {
      /* private mode / quota — preferences are a convenience, not a requirement */
    }
  }, [prefs])

  // '/' jumps to search, the way every other list in this product family does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      const el = document.activeElement
      if (el instanceof HTMLElement && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)) return
      // Never steal focus from an open dialog.
      if (document.querySelector('.modal')) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const approvalCounts = useMemo(() => {
    const c = { all: machines?.length ?? 0, approved: 0, pending: 0, revoked: 0 }
    for (const m of machines ?? []) c[m.status] += 1
    return c
  }, [machines])

  const runtimeCounts = useMemo(() => {
    const c: Record<RuntimeFilter, number> = { all: machines?.length ?? 0, running: 0, busy: 0, idle: 0, offline: 0 }
    for (const m of machines ?? []) c[runtimeState(m).bucket] += 1
    return c
  }, [machines])

  const visible = useMemo(() => {
    const filtered = (machines ?? []).filter((m) => {
      if (prefs.approval !== 'all' && m.status !== prefs.approval) return false
      if (prefs.runtime !== 'all' && runtimeState(m).bucket !== prefs.runtime) return false
      return matchesQuery(m, query)
    })
    return sortMachines(filtered, prefs.sort)
  }, [machines, prefs, query])

  const filtered = prefs.approval !== 'all' || prefs.runtime !== 'all' || query.trim() !== ''

  async function run(m: MachineView, fn: () => Promise<unknown>, okMessage = '操作成功') {
    setBusy(m.id)
    try {
      await fn()
      toast('ok', okMessage)
      await load()
    } catch (e) {
      toast('error', String((e as Error).message ?? e))
    } finally {
      setBusy(null)
    }
  }

  function onDaemon(m: MachineView, action: DaemonAction) {
    // Stopping dsh kills live consoles and restarting interrupts sessions, so
    // both ask first; starting is harmless and runs straight away.
    if (action === 'start') {
      void run(m, () => api.daemonStart(m.id), '已下发启动指令')
      return
    }
    setDaemonConfirm({ action, m })
  }

  async function copyId(m: MachineView) {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(m.id)
      } else {
        // http (non-localhost) has no async clipboard API — fall back to the
        // legacy path rather than silently doing nothing.
        const ta = document.createElement('textarea')
        ta.value = m.id
        ta.setAttribute('readonly', '')
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        const ok = document.execCommand('copy')
        document.body.removeChild(ta)
        if (!ok) throw new Error('copy command rejected')
      }
      toast('ok', `已复制机器 ID：${m.id}`)
    } catch {
      toast('error', '复制失败，请手动选择机器 ID')
    }
  }

  const chips: { key: ApprovalFilter; label: string }[] = [
    { key: 'all', label: '全部' },
    { key: 'approved', label: '已批准' },
    { key: 'pending', label: '待批准' },
    { key: 'revoked', label: '已吊销' },
  ]

  return (
    <>
      <PageHeader
        title="机器目录"
        desc={isAdmin ? '批准、吊销并管理所有接入的节点机器' : '查看并操作分配给你的机器'}
        actions={
          /* Label stays put: auto-refresh runs every few seconds, and a button
             that keeps renaming itself is noise, not feedback. */
          <Button onClick={() => void load()} disabled={refreshing} title="立即刷新机器状态（列表也会自动刷新）">
            刷新
          </Button>
        }
      />

      <div className="card">
        <div className="card__body">
          <div className="machines-toolbar">
            <div className="machines-search">
              <span className="machines-search__icon">
                <SearchIcon />
              </span>
              <input
                ref={searchRef}
                className="input"
                placeholder="按名称或 ID 搜索…"
                title="按名称或机器 ID 搜索（快捷键 /）"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button type="button" className="machines-search__clear" aria-label="清除搜索" onClick={() => setQuery('')}>
                  ✕
                </button>
              ) : null}
            </div>
            <select className="select" aria-label="排序方式" value={prefs.sort} onChange={(e) => setPrefs({ ...prefs, sort: e.target.value as SortKey })}>
              {SORTS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>

          <div className="machines-filters">
            <div className="machines-chips" role="group" aria-label="按接入状态筛选">
              {chips
                .filter((c) => isAdmin || c.key === 'all' || approvalCounts[c.key] > 0)
                .map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    className={`chip ${prefs.approval === c.key ? 'chip--active' : ''}`}
                    aria-pressed={prefs.approval === c.key}
                    onClick={() => setPrefs({ ...prefs, approval: c.key })}
                  >
                    {c.label}
                    <span className="chip__count">{approvalCounts[c.key]}</span>
                  </button>
                ))}
            </div>
            <span className="machines-updated" title="列表会自动刷新；有机器正在启动/关闭/重启时刷新更快">
              <span className={`machines-updated__dot ${refreshing ? 'machines-updated__dot--busy' : ''}`} />
              {updatedAt ? `自动刷新 · 更新于 ${new Date(updatedAt).toLocaleTimeString()}` : '加载中…'}
            </span>
          </div>

          {/* Fleet at a glance: the bar is the proportion of machines in each
              runtime bucket, and its legend doubles as the runtime filter. */}
          {machines && machines.length > 0 ? (
            <div className="machines-pulse">
              <div className="machines-pulse__keys" role="group" aria-label="按运行状态筛选">
                {RUNTIME_BUCKETS.map(({ value, label }) => {
                  const active = prefs.runtime === value
                  return (
                    <button
                      key={value}
                      type="button"
                      className={`pulse-key pulse-key--${RUNTIME_TONE[value]} ${active ? 'pulse-key--active' : ''}`}
                      aria-pressed={active}
                      title={active ? '再次点击取消筛选' : `只看${label}的机器`}
                      onClick={() => setPrefs({ ...prefs, runtime: active ? 'all' : value })}
                    >
                      <span className="pulse-key__dot" />
                      {label}
                      <span className="pulse-key__count">{runtimeCounts[value]}</span>
                    </button>
                  )
                })}
              </div>
              <div
                className="pulse-bar"
                role="img"
                aria-label={`共 ${machines.length} 台：` + RUNTIME_BUCKETS.map((b) => `${b.label} ${runtimeCounts[b.value]}`).join('、')}
              >
                {RUNTIME_BUCKETS.filter((b) => runtimeCounts[b.value] > 0).map((b) => (
                  <span
                    key={b.value}
                    className={`pulse-bar__seg pulse-bar__seg--${RUNTIME_TONE[b.value]}`}
                    style={{ flexGrow: runtimeCounts[b.value] }}
                    title={`${b.label} ${runtimeCounts[b.value]} 台`}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {err ? (
        <div className="machines-error" role="alert">
          <span>{err}</span>
          <Button onClick={() => void load()} disabled={refreshing}>
            重试
          </Button>
        </div>
      ) : null}

      {machines === null ? (
        <div className="machines-grid">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <MachineCardSkeleton key={i} />
          ))}
        </div>
      ) : visible.length === 0 ? (
        <Card>
          <Empty>
            {machines.length === 0 ? '暂无机器，等待节点接入' : filtered ? '没有匹配的机器' : '暂无机器'}
            {machines.length > 0 && filtered ? (
              <div style={{ marginTop: 12 }}>
                <Button
                  onClick={() => {
                    setQuery('')
                    setPrefs({ ...prefs, approval: 'all', runtime: 'all' })
                  }}
                >
                  清除筛选
                </Button>
              </div>
            ) : null}
          </Empty>
        </Card>
      ) : (
        <div className="machines-grid">
          {visible.map((m) => (
            <MachineCard
              key={m.id}
              m={m}
              now={now}
              isAdmin={isAdmin}
              busy={busy === m.id}
              onConsole={onOpenConsole}
              onApprove={(x) => void run(x, () => api.approveMachine(x.id))}
              onDaemon={onDaemon}
              onEdit={(x) => setEdit({ m: x, name: x.name })}
              onRevoke={(x) => setConfirm({ kind: 'revoke', m: x })}
              onDelete={(x) => setConfirm({ kind: 'delete', m: x })}
              onCopyId={(x) => void copyId(x)}
            />
          ))}
        </div>
      )}

      <Modal
        open={confirm !== null}
        title={confirm?.kind === 'revoke' ? '吊销机器' : '删除机器'}
        confirmLabel={confirm?.kind === 'revoke' ? '吊销' : '删除'}
        danger
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (!confirm) return
          const { kind, m } = confirm
          setConfirm(null)
          void run(m, () => (kind === 'revoke' ? api.revokeMachine(m.id) : api.deleteMachine(m.id)))
        }}
      >
        {confirm ? (
          <p style={{ margin: 0 }}>
            {confirm.kind === 'revoke' ? (
              <>
                确定吊销机器 <strong>{confirm.m.name}</strong>（<span className="mono">{shortId(confirm.m.id)}</span>）？吊销后节点将断开连接。
              </>
            ) : (
              <>
                确定删除机器 <strong>{confirm.m.name}</strong>（<span className="mono">{shortId(confirm.m.id)}</span>）？此操作不可撤销。
              </>
            )}
          </p>
        ) : null}
      </Modal>

      {/* Daemon lifecycle confirmation: stopping dsh kills remote consoles, so it
          is not something to trigger with a stray click. */}
      <Modal
        open={daemonConfirm !== null}
        title={daemonConfirm?.action === 'stop' ? '关闭 dsh' : '重启 dsh'}
        confirmLabel={daemonConfirm?.action === 'stop' ? '关闭' : '重启'}
        danger={daemonConfirm?.action === 'stop'}
        onClose={() => setDaemonConfirm(null)}
        onConfirm={() => {
          if (!daemonConfirm) return
          const { action, m } = daemonConfirm
          setDaemonConfirm(null)
          void run(m, () => (action === 'stop' ? api.daemonStop(m.id) : api.daemonRestart(m.id)), action === 'stop' ? '已下发关闭指令' : '已下发重启指令')
        }}
      >
        {daemonConfirm ? (
          <p style={{ margin: 0 }}>
            {daemonConfirm.action === 'stop' ? (
              <>
                确定关闭机器 <strong>{daemonConfirm.m.name}</strong>（<span className="mono">{shortId(daemonConfirm.m.id)}</span>）上的 dsh？
                正在使用该机器控制台的人会立刻断开；守护进程仍在线，可以再次「启动」。
              </>
            ) : (
              <>
                确定重启机器 <strong>{daemonConfirm.m.name}</strong>（<span className="mono">{shortId(daemonConfirm.m.id)}</span>）上的 dsh？
                正在进行的会话会短暂中断。
              </>
            )}
          </p>
        ) : null}
      </Modal>

      {/* Machine edit: the name is the only editable field; the rest is read-only
          metadata, shown with the same status vocabulary as the card. */}
      <Modal
        open={edit !== null}
        title="编辑机器"
        confirmLabel="保存"
        onClose={() => setEdit(null)}
        onConfirm={() => {
          if (!edit) return
          const name = edit.name.trim()
          if (!name) {
            toast('error', '名称不能为空')
            return
          }
          const { m } = edit
          setEdit(null)
          void run(m, () => api.renameMachine(m.id, name))
        }}
      >
        {edit ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <Field label="名称">
              <input
                className="input"
                value={edit.name}
                maxLength={64}
                placeholder="机器名称"
                spellCheck={false}
                autoFocus
                onChange={(e) => setEdit({ ...edit, name: e.target.value })}
              />
            </Field>
            <dl className="kv">
              <dt>机器 ID</dt>
              <dd className="mono">{edit.m.id}</dd>
              <dt>接入状态</dt>
              <dd>
                <StatusBadge status={edit.m.status} />
              </dd>
              <dt>运行状态</dt>
              <dd>
                {runtimeState(edit.m).label}
                <span className="muted"> · {runtimeState(edit.m).hint}</span>
              </dd>
              <dt>链路</dt>
              <dd>
                控制台链路 {linkStates(edit.m).console.label} · 守护链路 {linkStates(edit.m).supervisor.label}
                <span className="muted">
                  {' '}
                  · 守护服务{edit.m.daemonEnabled ? '已启用' : '未启用'}
                  {edit.m.daemonState ? `（最后上报：${daemonLabel(edit.m.daemonState, edit.m.daemonAction)}）` : ''}
                </span>
              </dd>
              <dt>版本</dt>
              <dd>
                dsh {edit.m.dshVersion ?? '—'} · 接入插件 {edit.m.agentVersion ?? '—'}
              </dd>
              <dt>创建于</dt>
              <dd>{formatTime(edit.m.createdAt)}</dd>
            </dl>
          </div>
        ) : null}
      </Modal>
    </>
  )
}
