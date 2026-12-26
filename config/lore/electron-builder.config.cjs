// Upstream's packaging with two differences: our release repository, and no publisher name,
// because our installer is unsigned and electron-updater would otherwise refuse it.
const upstream = require('../electron-builder.config.cjs')

const { publisherName: _signedByUpstream, ...signtoolOptions } = upstream.win.signtoolOptions

module.exports = {
  ...upstream,
  win: { ...upstream.win, signtoolOptions, verifyUpdateCodeSignature: false },
  publish: { provider: 'github', owner: 'maxpowerart', repo: 'orca', releaseType: 'draft' }
}
