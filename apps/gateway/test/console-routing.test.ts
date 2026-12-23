import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { consoleMachineFromReferer } from '../src/authz.js'
import { injectConsoleScope } from '../src/console-adapt.js'

describe('console routing helpers', () => {
  it('parses the machine id from a console Referer URL', () => {
    expect(consoleMachineFromReferer('https://gw.example/console/m-1/')).toBe('m-1')
    expect(consoleMachineFromReferer('https://gw.example/console/m-1/api/x?y=1')).toBe('m-1')
    expect(consoleMachineFromReferer('https://gw.example/console/m%2D1/')).toBe('m-1')
    expect(consoleMachineFromReferer('https://gw.example/portal/machines')).toBeUndefined()
    expect(consoleMachineFromReferer('not a url')).toBeUndefined()
    expect(consoleMachineFromReferer(undefined)).toBeUndefined()
  })

  it('injects the console scope script once', () => {
    const html = injectConsoleScope('<html><head></head><body></body></html>')
    expect(html).toContain('dsh-gw-console-scope')
    expect(html).toContain('dsh-gw-console-scope-js')
    expect(injectConsoleScope(html)).toBe(html)
  })
})

interface ScopeHarness {
  window: any
  ws: { url: string; protocols?: unknown }[]
  fetch: any[]
  xhr: unknown[][]
}

function runScope(): ScopeHarness {
  const html = injectConsoleScope('<html><head></head><body></body></html>')
  const match = /<script id="dsh-gw-console-scope-js">([\s\S]*?)<\/script>/.exec(html)
  expect(match).not.toBeNull()
  const script = match![1]

  const ws: ScopeHarness['ws'] = []
  const fetch: ScopeHarness['fetch'] = []
  const xhr: ScopeHarness['xhr'] = []

  class FakeWS {
    static CONNECTING = 0
    static OPEN = 1
    static CLOSING = 2
    static CLOSED = 3
    constructor(url: string, protocols?: unknown) {
      ws.push({ url, protocols })
    }
  }
  class FakeRequest {
    url: string
    input?: unknown
    constructor(url: string, input?: unknown) {
      this.url = url
      this.input = input
    }
  }
  function FakeXHR(this: { open?: unknown }) {}
  FakeXHR.prototype.open = function (...args: unknown[]) {
    xhr.push(args)
  }

  const window: any = {
    WebSocket: FakeWS,
    Request: FakeRequest,
    fetch: (input: unknown, init: unknown) => {
      fetch.push({ input, init })
      return Promise.resolve()
    },
    XMLHttpRequest: FakeXHR,
  }
  const context = {
    location: {
      protocol: 'https:',
      host: 'gw.example',
      href: 'https://gw.example/console/AAA/',
      pathname: '/console/AAA/',
    },
    URL,
    Request: FakeRequest,
    Array,
    window,
  }
  vm.runInNewContext(script, context)
  return { window, ws, fetch, xhr }
}

describe('injected console scope script', () => {
  it('prefixes same-origin WebSocket URLs, including reconnects and relative forms', () => {
    const h = runScope()
    new h.window.WebSocket('wss://gw.example/api/remote.mux')
    new h.window.WebSocket('/api/remote.mux', ['proto'])
    new h.window.WebSocket('wss://gw.example/console/AAA/api/remote.mux')
    new h.window.WebSocket('wss://other.example/api/remote.mux')

    expect(h.ws.map((w) => w.url)).toEqual([
      'wss://gw.example/console/AAA/api/remote.mux',
      'wss://gw.example/console/AAA/api/remote.mux',
      'wss://gw.example/console/AAA/api/remote.mux',
      'wss://other.example/api/remote.mux',
    ])
    expect(h.ws[1].protocols).toEqual(['proto'])
  })

  it('prefixes same-origin fetch and XHR URLs', () => {
    const h = runScope()
    h.window.fetch('https://gw.example/api/upload', { method: 'POST' })
    h.window.fetch('/api/agent-cli.upload')
    h.window.fetch('https://gw.example/console/AAA/api/x')
    h.window.fetch('https://other.example/api/x')
    const request = new h.window.Request('/api/in-request')
    h.window.fetch(request)
    expect(h.fetch.map((f) => (typeof f.input === 'string' ? f.input : f.input.url))).toEqual([
      'https://gw.example/console/AAA/api/upload',
      'https://gw.example/console/AAA/api/agent-cli.upload',
      'https://gw.example/console/AAA/api/x',
      'https://other.example/api/x',
      'https://gw.example/console/AAA/api/in-request',
    ])

    const x = new h.window.XMLHttpRequest()
    x.open('POST', '/api/agent-cli.upload')
    x.open('GET', '/console/AAA/api/y')
    expect(h.xhr).toEqual([
      ['POST', 'https://gw.example/console/AAA/api/agent-cli.upload'],
      ['GET', '/console/AAA/api/y'],
    ])
  })
})
