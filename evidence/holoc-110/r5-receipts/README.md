# HOLOC-110 R5 simulator receipts

Debug-only Honda emulator, synthetic localhost fixture, `io.automaticai.holocene.qa110`, user 10. Installer metadata is simulated com.android.vending, **not Play trust**. Emulator microphone passthrough was read back `realAudioEnabled False`; no host room microphone or live agent send. Guest-output tap is not intelligibility proof. Hardware wheel mapping is not established by injected keycodes.

- `simulator-commands.json`: timestamped command outcomes, bounded QA-package audio history, permission and top-activity extracts. Its `logs` output is empty because the collection filter failed to trim logcat's leading spaces; the independently captured `speech-log.txt` has the correctly filtered QA process events from the same run. Command completion timestamps can lag device event timestamps due to shell return; logcat epoch timestamps are device wall-clock.
- `speech-log.txt`: bounded single QA PID, single test time interval; shows TTS wording, completion, UX changes, and mic state transitions.
- `tap-offer-packets.jsonl` and `tap-summary.json`: exact guest-output packet levels during each offer's speech-log interval. No audio waveform is retained.
- `fixture.html`: exact synthetic test page; no sends.
- The QA APK SHA-256 was `c8dce8a54b4e5753f2a5b4e55415427a06b27b4a704a6856de8b7a30c5d5dc17`; built from the candidate application source represented by the accompanying commit. Install succeeded; the APK itself is not retained here.

Audio history retained `rec start riid:1183 session:1177` at 17:10:29.552 after explicit Record and `rec stop` for the same pair at 17:10:38.492 after wheel Cancel. Before explicit Record, the last stored QA recording was riid 1071, already stopped. Review the actual extracts, not this summary alone.

The test harnesses run actual compiled application bytecode with synthetic Android framework stubs, not on-device contention/expiry evidence. See the parent implementation report for remaining coverage limits and checks.
