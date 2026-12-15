// The machine catalog's status model — pure, no React, so it can be reasoned
// about (and tested) on its own.
//
// A machine carries FOUR independent facts, and the old table blurred them into
// one row: approval (`status`), the console socket (`consoleConnected`), the
// supervisor socket (`supervisorConnected`) and the dsh lifecycle the supervisor
// last reported (`daemonState`). `online` is just "either socket", which reads as
// a green light even when dsh is down and no console can be opened.
//
// So the card shows one derived headline state (this file) plus the two links
// explicitly, and never claims more than the sockets can prove:
//   - no supervisor socket  → 离线, whatever the last reported state was;
//   - `starting` is the gateway's umbrella for "in flight" (it also reports it
//     when dsh is up but the plugin has not dialled back yet) — the action tells
//     us which wording is honest.

import type { DaemonState, MachineView } from './types'

/**
 * `idle` (supervised, dsh deliberately off) and `offline` (nothing reachable)
 * are both quiet, but they are not the same fact — the first is a machine you
 * can start right now, the second is a machine you cannot see at all. They get
 * separate neutrals so the rail and the fleet bar tell them apart.
 */
export type Tone = 'ok' | 'warn' | 'bad' | 'idle' | 'offline' | 'muted'

/** Coarse bucket used by the runtime filter and by the default sort. */
export type RuntimeBucket = 'running' | 'busy' | 'idle' | 'offline'

export type RuntimeKey =
  | 'running'
  | 'starting'
  | 'stopping'
  | 'restarting'
  | 'linking'
  | 'stopped'
  | 'exited'
  | 'unknown'
  | 'offline'
  | 'pending'
  | 'revoked'

export interface RuntimeState {
  key: RuntimeKey
  bucket: RuntimeBucket
  tone: Tone
  /** Headline label, e.g. 运行中 / 启动中… / 离线. */
  label: string
  /** One sentence saying what that means for the operator right now. */
  hint: string
}

/** Attention order for the default sort: usable first, anomalies before idle. */
const ORDER: Record<RuntimeKey, number> = {
  running: 0,
  starting: 1,
  restarting: 2,
  stopping: 3,
  linking: 4,
  pending: 5,
  exited: 6,
  unknown: 7,
  stopped: 8,
  offline: 9,
  revoked: 10,
}

export function runtimeOrder(state: RuntimeState): number {
  return ORDER[state.key]
}

/** dsh lifecycle label as reported by the machine's own supervisor. */
export function daemonLabel(state: DaemonState, action?: string): string {
  switch (state) {
    case 'running':
      return '运行中'
    case 'starting':
      return transientLabel(action)
    case 'stopped':
      return '已关闭'
    case 'exited':
      return '已退出'
    case 'unknown':
      return '状态未知'
    default:
      return '未上报'
  }
}

/** `starting` covers start, stop and restart — and "up but not dialled in yet". */
function transientLabel(action?: string): string {
  switch (action) {
    case 'start':
      return '启动中…'
    case 'stop':
      return '关闭中…'
    case 'restart':
      return '重启中…'
    default:
      return '等待接入…'
  }
}

function transient(action?: string): RuntimeState {
  switch (action) {
    case 'start':
      return { key: 'starting', bucket: 'busy', tone: 'warn', label: '启动中…', hint: '正在启动 dsh，插件连回网关后即可打开控制台。' }
    case 'stop':
      return { key: 'stopping', bucket: 'busy', tone: 'warn', label: '关闭中…', hint: '正在关闭 dsh，正在使用该机器控制台的人会断开。' }
    case 'restart':
      return { key: 'restarting', bucket: 'busy', tone: 'warn', label: '重启中…', hint: '正在重启 dsh，进行中的会话会短暂中断。' }
    default:
      // The gateway reports `starting` with no action when its supervisor says
      // dsh is running but the console socket is still missing.
      return { key: 'linking', bucket: 'busy', tone: 'warn', label: '等待接入…', hint: 'dsh 已运行，但插件尚未连回网关，控制台暂不可用。' }
  }
}

/**
 * The single headline state of a machine. Precedence matters: approval gates
 * everything, an in-flight action beats a stale lifecycle report, and a live
 * console socket is the only proof that dsh is actually usable.
 */
export function runtimeState(m: MachineView): RuntimeState {
  if (m.status === 'revoked') {
    return { key: 'revoked', bucket: 'offline', tone: 'bad', label: '已吊销', hint: '接入凭据已吊销，节点不会再连回网关；需要重新配对才能恢复。' }
  }
  if (m.status === 'pending') {
    return { key: 'pending', bucket: 'offline', tone: 'warn', label: '待批准', hint: '等待管理员批准，批准后节点才能建立连接。' }
  }
  if (m.supervisorConnected && m.daemonState === 'starting') return transient(m.daemonAction)
  if (m.consoleConnected) {
    return { key: 'running', bucket: 'running', tone: 'ok', label: '运行中', hint: '控制台链路已连接，可以直接打开 dsh 控制台。' }
  }
  if (m.supervisorConnected) {
    switch (m.daemonState) {
      case 'running':
        return transient()
      case 'exited':
        return { key: 'exited', bucket: 'idle', tone: 'bad', label: '已退出', hint: 'dsh 意外退出，不会自动拉起；守护进程在线，可远程「启动」。' }
      case 'unknown':
        return { key: 'unknown', bucket: 'idle', tone: 'warn', label: '状态未知', hint: '守护进程在线，但状态探测没有给出结果。' }
      default:
        return { key: 'stopped', bucket: 'idle', tone: 'idle', label: '已关闭', hint: 'dsh 未运行；守护进程在线，可远程「启动」。' }
    }
  }
  // No supervisor socket: the lifecycle is unverifiable, so say 离线 and move
  // the last reported state into the explanation instead of the headline.
  const supervised = m.daemonEnabled || m.daemonState !== ''
  return {
    key: 'offline',
    bucket: 'offline',
    tone: 'offline',
    label: '离线',
    hint: supervised
      ? `守护进程未连接：无法远程启停，也无法确认 dsh 现在是否在运行（最后上报：${daemonLabel(m.daemonState, m.daemonAction)}）。`
      : '机器未连回网关，也未接入守护进程，无法远程启动。',
  }
}

export interface LinkState {
  label: string
  tone: Tone
  title: string
}

/**
 * The two sockets, shown side by side. `未接入` (never supervised) is kept
 * distinct from `断开` (was supervised, socket gone) — an empty cell would hide
 * the difference between "not set up" and "broken".
 */
export function linkStates(m: MachineView): { console: LinkState; supervisor: LinkState } {
  const supervised = m.daemonEnabled || m.daemonState !== ''
  return {
    console: m.consoleConnected
      ? { label: '在线', tone: 'ok', title: 'dsh 内的接入插件持有网关连接：控制台可用' }
      : { label: '断开', tone: 'muted', title: '插件未连回网关（dsh 未运行，或插件未接入）：控制台不可用' },
    supervisor: m.supervisorConnected
      ? { label: '在线', tone: 'ok', title: '守护进程持有网关连接：可远程启动/关闭/重启 dsh' }
      : supervised
        ? { label: '断开', tone: 'warn', title: '守护进程未连接：无法远程启停 dsh，也无法确认 dsh 的运行状态' }
        : { label: '未接入', tone: 'muted', title: '该机器未接入守护进程（supervisor）：无法远程启动/关闭/重启 dsh' },
  }
}

// ---- filtering / sorting ------------------------------------------------------

export type ApprovalFilter = 'all' | 'approved' | 'pending' | 'revoked'
export type RuntimeFilter = 'all' | RuntimeBucket
export type SortKey = 'state' | 'name' | 'heartbeat' | 'created'

/** The four runtime buckets, in fleet-bar order. */
export const RUNTIME_BUCKETS: { value: RuntimeBucket; label: string }[] = [
  { value: 'running', label: '运行中' },
  { value: 'busy', label: '处理中' },
  { value: 'idle', label: '未运行' },
  { value: 'offline', label: '离线' },
]

export const RUNTIME_FILTERS: { value: RuntimeFilter; label: string }[] = [{ value: 'all', label: '全部运行状态' }, ...RUNTIME_BUCKETS]

/** Colour of a runtime bucket — shared by the card rail and the fleet bar. */
export const RUNTIME_TONE: Record<RuntimeBucket, Tone> = {
  running: 'ok',
  busy: 'warn',
  idle: 'idle',
  offline: 'offline',
}

export const SORTS: { value: SortKey; label: string }[] = [
  { value: 'state', label: '状态优先' },
  { value: 'name', label: '按名称' },
  { value: 'heartbeat', label: '最近心跳' },
  { value: 'created', label: '最近接入' },
]

export function matchesQuery(m: MachineView, q: string): boolean {
  if (!q) return true
  const needle = q.trim().toLowerCase()
  if (!needle) return true
  return m.name.toLowerCase().includes(needle) || m.id.toLowerCase().includes(needle)
}

function ts(iso?: string): number {
  if (!iso) return 0
  const t = new Date(iso).getTime()
  return Number.isNaN(t) ? 0 : t
}

/** Sort a copy: the state order is the tie-breaker for every explicit sort. */
export function sortMachines(machines: MachineView[], sort: SortKey): MachineView[] {
  const byName = (a: MachineView, b: MachineView) => a.name.localeCompare(b.name, 'zh-Hans-CN')
  const byState = (a: MachineView, b: MachineView) => runtimeOrder(runtimeState(a)) - runtimeOrder(runtimeState(b))
  return [...machines].sort((a, b) => {
    switch (sort) {
      case 'name':
        return byName(a, b) || byState(a, b)
      case 'heartbeat':
        return ts(b.lastHeartbeatAt) - ts(a.lastHeartbeatAt) || byName(a, b)
      case 'created':
        return ts(b.createdAt) - ts(a.createdAt) || byName(a, b)
      default:
        return byState(a, b) || byName(a, b)
    }
  })
}

// ---- formatting ---------------------------------------------------------------

/** Compact age for the heartbeat cell; the full timestamp lives in the title. */
export function relativeTime(iso: string | undefined, now: number): string {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return iso
  const sec = Math.max(0, Math.round((now - t) / 1000))
  if (sec < 10) return '刚刚'
  if (sec < 60) return `${sec} 秒前`
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  return `${Math.floor(hour / 24)} 天前`
}

/** A heartbeat only arrives while the plugin is connected; old ones are stale. */
export function heartbeatStale(iso: string | undefined, now: number): boolean {
  if (!iso) return true
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return true
  return now - t > 5 * 60 * 1000
}
