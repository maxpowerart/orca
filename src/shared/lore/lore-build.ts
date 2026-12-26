/** This build updates only from its own releases; upstream's would silently remove Lore support. */
export const LORE_BUILD_LABEL = 'Lore build'
export const LORE_RELEASE_REPO = 'maxpowerart/orca'
export const LORE_RELEASES_URL = `https://github.com/${LORE_RELEASE_REPO}/releases`

/** Last gate before the updater: whatever chose the address, only our releases or a local build pass. */
export function assertLoreUpdateFeed(url: string): string {
  const { protocol, hostname } = new URL(url)
  const local = protocol === 'http:' && (hostname === '127.0.0.1' || hostname === 'localhost')
  if (!local && !url.startsWith(`${LORE_RELEASES_URL}/`)) {
    throw new Error(`Refused an update feed outside ${LORE_RELEASES_URL}: ${url}`)
  }
  return url
}
