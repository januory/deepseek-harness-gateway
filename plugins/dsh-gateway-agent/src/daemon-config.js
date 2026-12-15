// dsh-gateway-agent — daemon-supervision config + runtime state (ADR-0010 §3).
//
// Two files, both under `$DSH_HOME/dsh-gateway-agent/`, shared by the in-dsh
// plugin half and the standalone supervisor process:
//
//   daemon.json  — what to run and how to start/stop/restart it. Written by the
//                  plugin (settings card → saveDaemonConfig) and read by the
//                  supervisor. User-owned: the supervisor never rewrites it.
//   daemon-state.json — the supervisor's runtime state (state, pid, last error,
//                  last control result). Written by the supervisor only, so the
//                  plugin settings card can show it without an extra socket.
//
// The scripts are deliberately plain command strings shown in the UI with
// offline-safe defaults: the operator can always read and edit exactly what the
// gateway will execute on this machine.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DaemonState } from './protocol.js'
import { configDir } from './config.js'

export { DaemonState }

export const DAEMON_CONFIG_FILE = 'daemon.json'
export const DAEMON_STATE_FILE = 'daemon-state.json'

/** Where the standalone supervisor entry lives, resolved at plugin load time. */
export const SUPERVISOR_ENTRY_FILE = 'daemon.js'

/** Stop escalation default: how long a graceful stop may take before SIGKILL. */
export const DEFAULT_STOP_TIMEOUT_MS = 10_000

/**
 * The Windows helper's path as stored in daemon.json.
 *
 * Deliberately NOT derived from this module's own URL: the settings card saves
 * the scripts into a shared file, so a path computed here would freeze the
 * node_modules directory of whichever copy saved last. Installing the plugin
 * through the dsh profile (`dsh plugin add @januory/dsh-gateway-agent`) always
 * lands it under `<dsh home>/profiles/web/node_modules/`, which is what the
 * plugin's supervisor command and the scheduled-task sample use too.
 */
export function windowsHelperPath(home = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  return join(home, 'profiles', 'web', 'node_modules', '@januory', 'dsh-gateway-agent', 'service', 'dsh-lifecycle.ps1')
}

/**
 * Default start/stop/restart/status scripts, per platform. They are only
 * defaults — the settings card renders them as editable text and the supervisor
 * executes exactly what is stored.
 *
 * Placeholders (expanded by the supervisor at run time): `{port}` (dsh web
 * port), `{home}` (dsh home, usually `$DSH_HOME`), `{dshHome}` (same value),
 * `{pid}` (managed child pid, empty in script mode).
 *
 * BOTH platform defaults go through a shipped lifecycle helper instead of a
 * one-liner (`taskkill /im dsh.exe`, `pkill -f "dsh web"`). Both one-liners are
 * wrong on a machine that runs dsh from a checkout (`node … bin.ts web`), and
 * both can take unrelated processes (or the supervisor itself) down with dsh.
 * The helpers identify dsh by the port it LISTENS on, fall back to a narrow
 * command-line match, and always exclude the supervisor's own process.
 */
export function defaultScripts(platform = process.platform) {
  if (platform === 'win32') {
    // `{port}` reaches the helper as its positional PORT argument.
    const helper = windowsHelperPath()
    const ps = (action) => `powershell -NoProfile -ExecutionPolicy Bypass -File "${helper}" ${action} {port}`
    return {
      shell: 'cmd',
      start: ps('start'),
      stop: ps('stop'),
      restart: '',
      status: ps('status'),
    }
  }
  // POSIX (macOS and Linux): same contract, implemented in sh. The helper starts
  // dsh detached (`nohup … &`) so it survives the supervisor, refuses to start
  // when `dsh` cannot be found (rather than silently succeeding), and passes
  // --no-open so a remote start never pops a browser on the machine.
  const helper = join(dirname(fileURLToPath(import.meta.url)), '..', 'service', 'dsh-lifecycle.sh')
  const sh = (action) => `sh "${helper}" ${action} {port}`
  return {
    shell: 'sh',
    start: sh('start'),
    stop: sh('stop'),
    restart: '',
    status: sh('status'),
  }
}

export function daemonConfigPath(dir) {
  return join(dir, DAEMON_CONFIG_FILE)
}

export function daemonStatePath(dir) {
  return join(dir, DAEMON_STATE_FILE)
}

/**
 * The full daemon config shape, with defaults applied. `enabled` is the
 * checkbox in the settings card; `supervise` holds the editable lifecycle
 * commands; `child` optionally spawns dsh directly as a managed child.
 */
export function defaultDaemonConfig(platform = process.platform) {
  const scripts = defaultScripts(platform)
  return {
    enabled: false,
    stopTimeoutMs: DEFAULT_STOP_TIMEOUT_MS,
    logFile: '',
    child: { command: '', cwd: '', env: {} },
    scripts: { ...scripts, restart: scripts.restart || '' },
  }
}

function readJson(path) {
  try {
    if (!existsSync(path)) return {}
    const raw = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function writeJson(path, value, mode) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(value, null, 2), mode ? { mode } : undefined)
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value : fallback
}

function clampTimeout(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 1_000) return DEFAULT_STOP_TIMEOUT_MS
  return Math.min(Math.round(n), 120_000)
}

function envMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out = {}
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === 'string') out[k] = v
  }
  return out
}

/**
 * The POSIX defaults shipped up to 0.2.2. Releases stored these verbatim in
 * daemon.json on first save, so an existing machine kept them after the
 * lifecycle helper shipped. Their start line opens a browser on every remote
 * start, and their probes match the `pnpm dsh web` wrapper instead of the real
 * dsh — an exact match is therefore not a user customization and is upgraded
 * on READ.
 */
const LEGACY_POSIX_DEFAULTS = Object.freeze({
  start: 'nohup dsh web --port {port} >/dev/null 2>&1 &',
  stop: 'pkill -f "dsh web"',
  status: 'pgrep -f "dsh web" >/dev/null',
})

/**
 * Windows scripts saved before the helper path became stable: every version up
 * to 0.2.5 wrote `powershell … -File "<this copy>/service/dsh-lifecycle.ps1"`,
 * i.e. the node_modules directory of whichever plugin copy saved the card last.
 * A second copy (a workspace link:, a pnpm store directory that is cleaned, an
 * update to a temp directory) takes the stored path down with it and every
 * start/stop/status then fails with exit 1 — on one machine that cost several
 * "fix" rounds, each fixing code that the stored path never reached.
 *
 * Recognized by shape, not by an exact string, so a path that merely differs
 * in case or slash style is matched too. Only the `<plugin>/service/` tail is
 * required: a script pointing at ANY copy of the helper is upgraded to the
 * stable profile path, and an operator's own script is left alone.
 *
 * A plain string scan (indexOf / lastIndexOf / slice), NOT a regex and NOT
 * String#endsWith: a regex that has to match a Windows path is easy to get
 * subtly wrong and fails silently, and on this machine's Node build
 * String#endsWith was measured to return true for a string that is not a
 * suffix (it compares one character too far left), so a suffix check written
 * with it never matches. Both facts cost several debug rounds; keep the scan
 * primitive-only.
 */
const HELPER_SCRIPT = 'dsh-lifecycle.ps1'

/**
 * True when the script invokes `powershell … -File` on a path that ends with
 * `<plugin>/service/dsh-lifecycle.ps1` (quoted or not) — that is, any copy of
 * the shipped helper. The script tail after the file name must be one of the
 * default invocations (` <action> {port}`, optionally quoted), so a customised
 * command is never rewritten.
 */
function isLegacyWindowsHelperScript(value) {
  const text = String(value).trim()
  if (!/^powershell(?:\.exe)?\s/i.test(text)) return false
  const at = text.indexOf(HELPER_SCRIPT)
  if (at === -1) return false
  // The path argument ends at the helper's file name, quoted or not: the next
  // character is a closing quote, whitespace, or the end of the string.
  const next = text.slice(at + HELPER_SCRIPT.length, at + HELPER_SCRIPT.length + 1)
  if (next !== '' && next !== '"' && next !== "'" && !/\s/.test(next)) return false
  // The directory holding the helper is the segment between the separator
  // BEFORE the file name and the separator before THAT. Walking only one
  // separator back lands on the separator immediately before the file name, so
  // the segment between it and the file name is always empty — the directory
  // must be one separator further back. Both separator styles are searched: a
  // stored path may use either.
  const sepBeforeHelper = Math.max(
    text.lastIndexOf(String.fromCharCode(92), at - 1),
    text.lastIndexOf('/', at - 1),
  )
  if (sepBeforeHelper === -1) return false
  const sepBeforeDir = Math.max(
    text.lastIndexOf(String.fromCharCode(92), sepBeforeHelper - 1),
    text.lastIndexOf('/', sepBeforeHelper - 1),
  )
  const dir = sepBeforeDir === -1 ? text.slice(0, sepBeforeHelper) : text.slice(sepBeforeDir + 1, sepBeforeHelper)
  if (dir.toLowerCase() !== 'service') return false
  // `…\service\dsh-lifecycle.ps1" start {port}` — the default invocation.
  const after = text.slice(at + HELPER_SCRIPT.length).replace(/^["']\s*/, '').trim()
  return ['start', 'stop', 'status'].some((action) => after === `${action} {port}`)
}

/**
 * Upgrade a stored Windows helper path to the stable profile path, keeping the
 * action (`start`/`stop`/`status` `{port}`). The new path is only written when
 * the helper is actually there: with no plugin in the web profile there is
 * nothing to point at, and rewriting the old one would lose the only script
 * that still works.
 */
function upgradeWindowsHelper(value, home) {
  const text = String(value).trim()
  // Suffix check without String#endsWith (broken on this machine's Node build —
  // see the note above): compare the last N characters by slice.
  const suffix = (name) => {
    const tail = `${name} {port}`
    return text.length >= tail.length && text.slice(text.length - tail.length) === tail
  }
  const action = ['start', 'stop', 'status'].find(suffix)
  const helper = windowsHelperPath(home)
  if (!existsSync(helper) || !action) return value
  // Rebuild the command around the stable path, keeping the action and {port}.
  const head = `powershell -NoProfile -ExecutionPolicy Bypass -File "${helper}"`
  return `${head} ${action} {port}`
}

/**
 * Normalize an untrusted daemon config (browser input, hand-edited file) into
 * the canonical shape. Unknown keys are dropped; every field type is coerced.
 */
export function normalizeDaemonConfig(input, platform = process.platform) {
  const defaults = defaultDaemonConfig(platform)
  const cfg = input && typeof input === 'object' ? input : {}
  const scripts = cfg.scripts && typeof cfg.scripts === 'object' ? cfg.scripts : {}
  const child = cfg.child && typeof cfg.child === 'object' ? cfg.child : {}
  const normalized = {
    enabled: cfg.enabled === true,
    stopTimeoutMs: clampTimeout(cfg.stopTimeoutMs ?? defaults.stopTimeoutMs),
    logFile: str(cfg.logFile),
    child: {
      command: str(child.command),
      cwd: str(child.cwd),
      env: envMap(child.env),
    },
    scripts: {
      shell: str(scripts.shell, defaults.scripts.shell) || defaults.scripts.shell,
      start: str(scripts.start, defaults.scripts.start),
      stop: str(scripts.stop, defaults.scripts.stop),
      restart: str(scripts.restart),
      status: str(scripts.status, defaults.scripts.status),
    },
  }
  if (platform !== 'win32') {
    for (const key of ['start', 'stop', 'status']) {
      if (normalized.scripts[key] === LEGACY_POSIX_DEFAULTS[key]) {
        normalized.scripts[key] = defaults.scripts[key]
      }
    }
  } else {
    const home = process.env.DSH_HOME
    for (const key of ['start', 'stop', 'status']) {
      if (isLegacyWindowsHelperScript(normalized.scripts[key])) {
        normalized.scripts[key] = upgradeWindowsHelper(normalized.scripts[key], home)
      }
    }
  }
  return normalized
}

export function readDaemonConfig(dir) {
  return normalizeDaemonConfig(readJson(daemonConfigPath(dir)))
}

export function writeDaemonConfig(dir, config) {
  // The settings card sends the scripts it shows, which may be a legacy stored
  // one; persisting that verbatim is what keeps a dead path alive. Normalize as
  // if it were a read.
  const normalized = normalizeDaemonConfig(config)
  writeJson(daemonConfigPath(dir), normalized, 0o600)
  return normalized
}

/** Supervisor runtime state, with defaults. Missing file ⇒ never supervised. */
export function normalizeDaemonRuntime(input) {
  const cfg = input && typeof input === 'object' ? input : {}
  const state = Object.values(DaemonState).includes(cfg.state) ? cfg.state : DaemonState.UNKNOWN
  return {
    state,
    pid: Number.isInteger(cfg.pid) ? cfg.pid : null,
    supervisorPid: Number.isInteger(cfg.supervisorPid) ? cfg.supervisorPid : null,
    startedAt: typeof cfg.startedAt === 'string' ? cfg.startedAt : null,
    updatedAt: typeof cfg.updatedAt === 'string' ? cfg.updatedAt : null,
    lastAction: typeof cfg.lastAction === 'string' ? cfg.lastAction : null,
    lastError: typeof cfg.lastError === 'string' ? cfg.lastError : null,
    lastActionAt: typeof cfg.lastActionAt === 'string' ? cfg.lastActionAt : null,
  }
}

export function readDaemonRuntime(dir) {
  return normalizeDaemonRuntime(readJson(daemonStatePath(dir)))
}

/**
 * Persist supervisor runtime state. Only the supervisor calls this — the plugin
 * reads it. Kept as an alias-free pair with readDaemonRuntime so the two halves
 * cannot disagree about the file shape.
 */
export function writeDaemonRuntime(dir, state) {
  const normalized = normalizeDaemonRuntime(state)
  writeJson(daemonStatePath(dir), normalized, 0o600)
  return normalized
}

/** Convenience for both halves: the shared data directory for this plugin. */
export function daemonDir() {
  return configDir()
}
