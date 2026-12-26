// Stands in for the phone app: shows the pages this desktop build serves and passes their calls to it,
// as the app's shell does. What is native in the app (pairing, camera, share sheet) is not here.
import { once } from 'node:events'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { chromium, type Page } from '@stablyai/playwright-test'
import {
  BRIDGE_NATIVE_GRANTS,
  createBridgeInitFrame
} from '../../../mobile/src/mobile-web-shell/bridge/protocol/bridge-init-frame'
import { MOBILE_RUNTIME_CLIENT_CAPABILITIES } from '../../../mobile/src/transport/connection/mobile-runtime-client-capabilities'
import type {
  MobileWebBundleBrotliRangeResult,
  MobileWebBundleManifestResult
} from '../../../src/shared/mobile-web-bundle/bundle-rpc-contract'
import { pairedRuntimeConnectionFromOffer } from '../../../src/shared/remote-runtime/pairing/paired-runtime-connection'
import { decodePairingOffer } from '../../../src/shared/remote-runtime/pairing/pairing'
import { openRemoteRuntimePassthroughSocket } from '../../../src/shared/remote-runtime/remote-runtime-passthrough-socket'
import type { PairedMobileClient } from '../remote/mobile-mirror/paired-mobile-client'

const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml'
}

type Frame = { id: string; type: string; method: string; params?: Record<string, unknown> }

/** The page's files, each read from the desktop over the paired connection. */
async function servePages(phone: PairedMobileClient) {
  const { manifest, rangeBytes } = await phone.call<MobileWebBundleManifestResult>(
    'mobileWeb.bundle.manifest'
  )
  const read = async (name: string): Promise<Buffer | null> => {
    const asset = manifest.assets.find(({ path }) => path === name)
    if (!asset) {
      return null
    }
    const packed = asset.brotliByteLength !== undefined
    const parts: Buffer[] = []
    for (let offset = 0, eof = false; !eof; offset += packed ? rangeBytes! : 48 * 1024) {
      const part = await phone.call<MobileWebBundleBrotliRangeResult>(
        packed ? 'mobileWeb.bundle.brotliRange' : 'mobileWeb.bundle.chunk',
        { buildId: manifest.buildId, path: name, offset }
      )
      parts.push(Buffer.from(part.dataBase64, 'base64'))
      eof = part.eof
    }
    const bytes = Buffer.concat(parts)
    return packed ? brotliDecompressSync(bytes) : bytes
  }
  const cache = new Map<string, Promise<Buffer | null>>()
  const server = createServer(async (request, response) => {
    const name = (request.url ?? '/').split('?')[0].slice(1) || manifest.entrypoint
    cache.set(name, cache.get(name) ?? read(name))
    const bytes = await cache.get(name)!.catch(() => null)
    response.writeHead(bytes ? 200 : 404, {
      'content-type': TYPES[extname(name)] ?? 'application/octet-stream'
    })
    response.end(bytes ?? undefined)
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { server, origin, manifest }
}

function nativeAnswer(store: Map<string, string>, { method, params = {} }: Frame): unknown {
  if (method === 'native.store.rows') {
    if (params.action === 'read') {
      const keys = params.keys as string[]
      return {
        values: keys.map((key) => store.get(`${params.table}:${key}`) ?? null),
        deferred: []
      }
    }
    for (const { key, value } of params.ops as { key: string; value: string | null }[]) {
      if (value === null) {
        store.delete(`${params.table}:${key}`)
      } else {
        store.set(`${params.table}:${key}`, value)
      }
    }
    return { written: true }
  }
  const answers: Record<string, unknown> = {
    'native.storage.read': { value: null },
    'native.pairings.installations': { installationIds: [] },
    'native.clipboard.write': { ok: true },
    'native.clipboard.read': { text: '' },
    'native.speech.act': { status: 'unsupported' },
    'native.a11y.announce': { ok: true }
  }
  return answers[method]
}

export type PhonePage = { page: Page; close: () => Promise<void> }

export async function openPhonePage(
  phone: PairedMobileClient,
  offer: { pairingUrl: string }
): Promise<PhonePage> {
  const { server, origin, manifest } = await servePages(phone)
  const pairing = decodePairingOffer(offer.pairingUrl)
  // Edge is part of Windows; it stays hidden.
  const browser = await chromium.launch({ channel: 'msedge', headless: true })
  const page = await browser.newPage({
    viewport: { width: 412, height: 860 },
    deviceScaleFactor: 2,
    hasTouch: true
  })
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (error) => console.log('[phone]', error.message.slice(0, 500)))
  const init = createBridgeInitFrame({
    sessionId: 'lore-phone',
    buildId: manifest.buildId,
    connection: {
      state: 'connected',
      reconnectAttempt: 0,
      lastConnectedAt: 1,
      lastInboundAt: 1,
      generation: 0
    },
    route: { pathname: '/h/desk' },
    pageRoutes: manifest.routes.map(({ pathname }) => pathname),
    granted: BRIDGE_NATIVE_GRANTS,
    host: { id: 'desk', name: 'Desk', endpoint: pairing.endpoint, lastConnected: 1 },
    storage: {},
    uiLocale: 'en',
    ownsHostArea: true
  })
  const post = (frame: object): Promise<void> =>
    page
      .evaluate(
        (data) =>
          (
            globalThis as unknown as { orcaBridge: { onmessage: (event: object) => void } }
          ).orcaBridge.onmessage({ data }),
        JSON.stringify({ v: init.v, ...frame })
      )
      .catch(() => undefined)
  const streams = new Map<string, number>()
  const socket = await openRemoteRuntimePassthroughSocket(
    pairedRuntimeConnectionFromOffer(pairing),
    MOBILE_RUNTIME_CLIENT_CAPABILITIES,
    {
      onText: (text) => {
        const response = JSON.parse(text)
        const seq = streams.get(response.id)
        if (seq === undefined) {
          void post({ id: response.id, type: 'reply', payload: response })
          return
        }
        streams.set(response.id, seq + 1)
        const { message } = response.error ?? {}
        void post({
          id: response.id,
          ...(response.ok
            ? { type: 'event', seq: seq + 1, payload: response.result }
            : { type: 'error', error: { category: 'rpc', message, isRpcDeliveryUnknown: false } })
        })
      },
      onBinary: () => {},
      onClose: () => {}
    },
    { timeoutMs: 15_000 }
  )
  const store = new Map<string, string>()
  await page.exposeBinding('postToShell', (_source, json: string) => {
    const frame = JSON.parse(json) as Frame & { envelope?: object; error?: { message: string } }
    if (frame.type === 'ready') {
      return post(init)
    }
    if (frame.type === 'notify' && frame.error) {
      console.log('[phone]', frame.error.message.slice(0, 500))
    }
    if (frame.type !== 'request' && frame.type !== 'subscribe') {
      return
    }
    const { id, method, params, envelope } = frame
    if (method.startsWith('native.')) {
      const result = nativeAnswer(store, frame)
      const answer =
        result === undefined
          ? { ok: false, error: { code: 'method_not_found', message: method } }
          : { ok: true, result }
      return post({ id, type: 'reply', payload: { id, ...answer, _meta: { runtimeId: 'shell' } } })
    }
    if (frame.type === 'subscribe') {
      streams.set(id, 0)
    }
    socket.send(
      JSON.stringify({ id, deviceToken: pairing.deviceToken, method, params, ...envelope })
    )
  })
  await page.addInitScript(() => {
    const shell = globalThis as unknown as {
      orcaBridge: object
      postToShell: (json: string) => void
    }
    shell.orcaBridge = { postMessage: (json: string) => shell.postToShell(json), onmessage: null }
  })
  await page.goto(origin)
  return {
    page,
    close: async () => {
      socket.close()
      await browser.close()
      server.close()
    }
  }
}
