# HOLOC-144 partial authority checkpoint — not an interoperable contract

This is an **incomplete, unreviewed source checkpoint**, not a native Summary
admission implementation or runtime enablement. Summary must remain denied.

The authority has an explicit internal `snapshot(...,
version='earshot-withdrawal.v2')` option. V1 remains the default and is unchanged.
For each active Summary, V2 reads the captured Unix-second deadline from the
same transaction as the active generation, requiring an exact attempt match
for route, generation, channel, key, digest and size and matching current context
revision and binding. A missing/inconsistent binding refuses the whole snapshot.
Expiration at the authority still occurs when its snapshot transaction runs;
at equality the generation is retired. No claim is made for an offline cached
snapshot, clock skew, monotonicity, or earlier withdrawal observed by native.

This is **not a completed version negotiation**: `withdrawal_adapter.Adapter`
still serves only V1, the per-install native transport does not request V2,
`WithdrawalAdmission` still strictly rejects V2 and only permits replies and
progress, and no native deadline stop is scheduled. There is no authenticated
producer-to-native V2 path or interoperability test. Do not add Summary to the
admission allowlist on the strength of this partial change. The HTTP negotiation,
strict decoder/journal history handling, durable anti-rollback and trusted clock
rules must be specified together, including old/new protocol transitions and
cached or delayed refresh. Protect against clock rollback and stop already-playing
output at expiry without relying on a new page signal or authority refresh.

Earlier owner invalidation is ordered within the existing authority transaction,
but existing producer documentation makes the external participating-owner
contract a prerequisite; an uncoordinated source writer or cached reader does not
establish immediate invalidation. HOLOC-142 owns `NativeAudioPath`, `SpeechHost`,
`SpeechArbiter` and `AgentPad`: coordinate a real expiry timer/stop and output
release confirmation at those seams rather than replacing their work. Receipts
must follow confirmed release, never a timer or admission-only observation.

Private namespace producer tests cover opt-in V2 generation/deadline binding,
unchanged V1, malformed binding failure, exact deadline retirement and invalid
scope/version. They do **not** cover actual V2 native decode, delayed refresh,
playing expiry, receipt ordering or replacement through native. Follow the
existing `HOLOC-141-EVIDENCE.md` private-gate invocation and add executable
producer-to-native tests before seeking acceptance. No live journal, service,
credential, audio output, deployment, or release was touched.
