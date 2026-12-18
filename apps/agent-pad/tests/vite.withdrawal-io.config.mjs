import { resolve } from 'node:path'
export default { build: { target: 'esnext', rollupOptions: { input: resolve('tests/withdrawal-io-fixture.html') } } }
