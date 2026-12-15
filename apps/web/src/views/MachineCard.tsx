// One machine, one card — the same component on desktop (grid) and on phones
// (single column). The catalog used to render a table for wide screens and a
// separate card list for narrow ones; two renderings of the same facts drift
// apart, so there is now only this.
import { useEffect, useRef, useState } from 'react'
import type { MachineView } from '../types'
import { Button, StatusBadge, formatTime, shortId } from '../ui'
import { heartbeatStale, linkStates, relativeTime, runtimeState, type LinkState } from '../machine-status'

export type DaemonAction = 'start' | 'stop' | 'restart'

export interface MachineCardProps {
  m: MachineView
  /** Shared clock tick, so relative heartbeats age without a refetch. */
  now: number
  isAdmin: boolean
  /** A control request for this machine is in flight. */
  busy: boolean
  onConsole: (m: MachineView) => void
  onApprove: (m: MachineView) => void
  onDaemon: (m: MachineView, action: DaemonAction) => void
  onEdit: (m: MachineView) => void
  onRevoke: (m: MachineView) => void
  onDelete: (m: MachineView) => void
  onCopyId: (m: MachineView) => void
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  )
}

function TerminalIcon() {
  return (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="4 17 10 11 4 5" />
      <line x1="12" y1="19" x2="20" y2="19" />
    </svg>
  )
}

function DotsIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
      <circle cx="5" cy="12" r="1.8" />
      <circle cx="12" cy="12" r="1.8" />
      <circle cx="19" cy="12" r="1.8" />
    </svg>
  )
}

interface MenuItem {
  label: string
  onSelect: () => void
  danger?: boolean
}

/**
 * Overflow menu for the destructive/rare actions. Kept out of the button row so
 * a card reads as "state first, one obvious next action" instead of six equal
 * buttons. Closes on outside click and Escape, and hands focus back to the
 * trigger; arrow keys walk the items.
 */
function MoreMenu({ items, label }: { items: MenuItem[]; label: string }) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Stop the page-level Escape handlers (modals) from seeing this one.
      e.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  useEffect(() => {
    if (open) list.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [open])

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])
    if (buttons.length === 0) return
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % buttons.length : (i - 1 + buttons.length) % buttons.length
    buttons[next].focus()
  }

  return (
    <div className="machine-menu" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        className="machine-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
      >
        <DotsIcon />
      </button>
      {open ? (
        <div className="machine-menu__list" role="menu" aria-label={label} ref={list} onKeyDown={onKeyDown}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={`machine-menu__item ${it.danger ? 'machine-menu__item--danger' : ''}`}
              onClick={() => {
                setOpen(false)
                it.onSelect()
              }}
            >
              {it.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

function LinkPill({ name, state }: { name: string; state: LinkState }) {
  return (
    <span className={`link-pill link-pill--${state.tone}`} title={state.title}>
      <span className="link-pill__dot" />
      <span className="link-pill__name">{name}</span>
      <span className="link-pill__value">{state.label}</span>
    </span>
  )
}

function Meta({ label, value, title, mono, stale }: { label: string; value: string; title?: string; mono?: boolean; stale?: boolean }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={`${mono ? 'mono' : ''} ${stale ? 'is-stale' : ''}`} title={title}>
        {value}
      </dd>
    </div>
  )
}

export function MachineCard({ m, now, isAdmin, busy, onConsole, onApprove, onDaemon, onEdit, onRevoke, onDelete, onCopyId }: MachineCardProps) {
  const state = runtimeState(m)
  const links = linkStates(m)
  const running = m.daemonState === 'running' || m.daemonState === 'starting'
  const canConsole = m.status === 'approved' && m.consoleConnected
  const showDaemon = isAdmin && m.supervisorConnected
  const menu: MenuItem[] = isAdmin
    ? [
        { label: '编辑名称', onSelect: () => onEdit(m) },
        ...(m.status === 'approved' ? [{ label: '吊销接入', onSelect: () => onRevoke(m) }] : []),
        { label: '删除机器', onSelect: () => onDelete(m), danger: true },
      ]
    : []
  const hasActions = m.status === 'approved' || (isAdmin && m.status === 'pending') || showDaemon || menu.length > 0

  return (
    <article className={`machine-card machine-card--${state.tone}`} aria-busy={busy} aria-label={`机器 ${m.name}`}>
      {busy ? <span className="machine-card__progress" aria-hidden="true" /> : null}

      <header className="machine-card__head">
        <div className="machine-card__ident">
          <h3 className="machine-card__name" title={m.name}>
            {m.name}
          </h3>
          <button type="button" className="machine-card__id mono" title={`复制机器 ID：${m.id}`} onClick={() => onCopyId(m)}>
            {shortId(m.id)}
            <CopyIcon />
          </button>
        </div>
        <StatusBadge status={m.status} />
      </header>

      <div className="machine-card__state">
        <div className="machine-card__state-row">
          <span className={`machine-card__state-dot ${state.bucket === 'busy' ? 'machine-card__state-dot--pulse' : ''}`} />
          {state.label}
        </div>
        <p className="machine-card__hint">{state.hint}</p>
      </div>

      <div className="machine-card__links">
        <LinkPill name="控制台链路" state={links.console} />
        <LinkPill name="守护链路" state={links.supervisor} />
      </div>

      <dl className="machine-card__meta">
        <Meta label="dsh 版本" value={m.dshVersion ?? '—'} title={m.dshVersion ? 'dsh 版本' : '插件尚未上报 dsh 版本'} mono />
        <Meta
          label="接入插件"
          value={m.agentVersion ?? '—'}
          title={m.agentVersion ? '网关接入插件（dsh-gateway-agent）版本' : '机器离线，未上报插件版本'}
          mono
        />
        <Meta
          label="最后心跳"
          value={relativeTime(m.lastHeartbeatAt, now)}
          title={m.lastHeartbeatAt ? formatTime(m.lastHeartbeatAt) : '从未收到心跳'}
          stale={heartbeatStale(m.lastHeartbeatAt, now)}
        />
        <Meta
          label="守护服务"
          value={m.daemonEnabled ? '已启用' : '未启用'}
          title="机器插件配置里的「守护进程服务」开关；勾选不等于已安装 supervisor，是否可远程启停看守护链路"
        />
      </dl>

      <footer className="machine-card__actions">
        {m.status === 'approved' ? (
          <Button
            variant="primary"
            disabled={!canConsole || busy}
            title={
              canConsole
                ? '打开该机器的 dsh 控制台'
                : m.daemonState === 'starting'
                  ? 'dsh 正在启动，连接建立后即可打开控制台'
                  : '机器未连接（dsh 未运行或插件未连回网关）'
            }
            onClick={() => onConsole(m)}
          >
            <TerminalIcon />
            控制台
          </Button>
        ) : null}
        {isAdmin && m.status === 'pending' ? (
          <Button variant="primary" disabled={busy} onClick={() => onApprove(m)}>
            批准
          </Button>
        ) : null}
        {showDaemon && !running ? (
          <Button disabled={busy} title="通过机器上的守护进程启动 dsh" onClick={() => onDaemon(m, 'start')}>
            启动
          </Button>
        ) : null}
        {showDaemon && running ? (
          <Button disabled={busy} title="停止 dsh（守护进程仍在线，可再次启动）" onClick={() => onDaemon(m, 'stop')}>
            关闭
          </Button>
        ) : null}
        {showDaemon ? (
          <Button disabled={busy} title="重启 dsh" onClick={() => onDaemon(m, 'restart')}>
            重启
          </Button>
        ) : null}
        {!hasActions ? <span className="machine-card__noaction muted">等待管理员批准后可用</span> : null}
        <span className="machine-card__actions-gap" />
        {menu.length > 0 ? <MoreMenu items={menu} label={`${m.name} 的更多操作`} /> : null}
      </footer>
    </article>
  )
}

/** Placeholder card with the real card's rhythm, so loading does not reflow. */
export function MachineCardSkeleton() {
  return (
    <div className="machine-card machine-card--skeleton" aria-hidden="true">
      <div className="machine-card__head">
        <div className="machine-card__ident">
          <span className="sk" style={{ width: '58%', height: 16 }} />
          <span className="sk" style={{ width: 88, height: 12 }} />
        </div>
        <span className="sk" style={{ width: 54, height: 20, borderRadius: 999 }} />
      </div>
      <span className="sk" style={{ height: 62, borderRadius: 8 }} />
      <div className="machine-card__links">
        <span className="sk" style={{ width: 116, height: 22, borderRadius: 999 }} />
        <span className="sk" style={{ width: 110, height: 22, borderRadius: 999 }} />
      </div>
      <div className="machine-card__meta">
        {[0, 1, 2, 3].map((i) => (
          <div key={i}>
            <span className="sk" style={{ width: 56, height: 11 }} />
            <span className="sk" style={{ width: 72, height: 13, marginTop: 5 }} />
          </div>
        ))}
      </div>
      <div className="machine-card__actions">
        <span className="sk" style={{ width: 92, height: 30, borderRadius: 8 }} />
        <span className="sk" style={{ width: 60, height: 30, borderRadius: 8 }} />
      </div>
    </div>
  )
}
