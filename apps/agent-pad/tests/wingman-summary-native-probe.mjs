// JVM integration driver, never a player. stdin/stdout carry synthetic test data only.
// The JVM supplies the actual reflected Android arity and checks the captured call through NativeAudioPath.
import { createInterface } from 'node:readline'
import { WingmanSummary } from '../src/wingman-summary.ts'

const emit = value => console.log(JSON.stringify(value))
// A strict negative fixture, NOT Android WebView overload-dispatch emulation.
// The default matches the JVM-reflected bridge; an override deliberately makes it incompatible.
const reflectedArity = Number(process.argv[2])
const expectedArity = Number(process.argv[4] ?? reflectedArity)
let answer
const host = {
  __hnDigestNonce: 'test-page',
  SpeechSynthesisUtterance: class { constructor(text) { this.text = text } },
  speechSynthesis: { speak: (...args) => emit({ kind: 'local-tts', api: 'speechSynthesis', args }), cancel() {} },
  HoloceneNative: {
    governedSummaryVersion() { return 1 },
    isDigestPageCurrent(nonce) { return nonce === host.__hnDigestNonce },
    offerGovernedSummary(...args) {
      if (args.length !== expectedArity) {
        emit({ kind: 'arity-rejected', expected: String(expectedArity), actual: String(args.length), args })
        throw Error('strict fixture arity mismatch')
      }
      emit({ kind: 'call', args })
    },
    cancelGovernedSummary(...args) { if (args.length !== 2) throw Error('Android cancel arity mismatch'); emit({ kind: 'stop', args }) },
    privateSpeechAdmission() {},
    speakUi: (...args) => emit({ kind: 'local-tts', api: 'speakUi', args }),
    speakPrivateUi: (...args) => emit({ kind: 'local-tts', api: 'speakPrivateUi', args }),
  },
}
const gate = { ready: true, allowed: true, transitions: [] }
const newSummary = () => new WingmanSummary({
  host, request: async () => answer,
  completionTimeoutMs: Number(process.argv[3]) || undefined,
  observer: { admission: () => gate, subscribe: listener => { listener(); return () => {} } },
  text: (key, text) => emit({ kind: 'text', key, text }),
  status: text => emit({ kind: 'status', text }),
  busy: key => emit({ kind: 'busy', key: key ?? '' }),
})
let summary = newSummary()
summary.open()
emit({ kind: 'ready' })
for await (const line of createInterface({ input: process.stdin })) {
  const command = JSON.parse(line)
  if (command.kind === 'run') {
    answer = command.answer
    await summary.run(command.key)
  } else if (command.kind === 'phase') {
    // Model the Android evaluateJavascript response arriving later, never an offer return value.
    await new Promise(resolve => setImmediate(resolve))
    host.__hnGovernedSummary?.(command.request, command.handle, command.phase)
  } else if (command.kind === 'cancel') summary.cancel()
  else if (command.kind === 'remount') { summary.close(); summary = newSummary(); summary.open() }
  else if (command.kind === 'wait') await new Promise(resolve => setTimeout(resolve, command.ms))
  else if (command.kind === 'close') { summary.close(); emit({ kind: 'done' }); break }
  emit({ kind: 'settled' })
}
summary.close()
