import { resolve } from 'node:path'
// The real Pad (via the trusted web fixture) and the raw IndexedDB store fixture in one build, so a second "tab" can
// hold or release an output token directly against the same database.
export default { build: { target: 'esnext', rollupOptions: { input: { web: resolve('tests/withdrawal-web-fixture.html'), io: resolve('tests/withdrawal-io-fixture.html') } } } }
