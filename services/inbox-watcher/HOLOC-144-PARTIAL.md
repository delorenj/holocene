# HOLOC-144 partial authority checkpoint — not an interoperable contract

This remains **incomplete and unreviewed**. Summary must remain denied.
A standalone request-start wall/elapsed timing envelope and fake-clock unit
regressions exist in native source; the V2 transport can create that envelope
before credential admission and the network request. It is not connected to
journal replay, controller trust, admission, or output expiry. In particular,
it is not evidence of cross-request clock rollback detection or synchronized
producer/device clocks. Cached responses must not be given a new envelope.
The source-only HTTP adapter now explicitly negotiates `GET /v2/withdrawal`;
the native transport can request it without falling back to V1 and an opt-in
strict decoder accepts the V2 wire. Neither is installed in the native journal
or active playback path. A disposable actual Summary producer snapshot passes
the native decoder and is deliberately denied admission.

The authority has an explicit internal `snapshot(...,
version='earshot-withdrawal.v2')` option. V1 remains the default and is unchanged.
V2 requires an authenticated installation binding and adds `installation_id`,
`issued_at` and `current_until` (Unix milliseconds), with a 5-second interval.
Lease issue is inside the same authority transaction as the revision and context
check. A source change after the transaction can remain unseen for the lease's
bounded lifetime; this is not immediate remote invalidation. Client enforcement
of this lease is **not implemented**: the new fields are currently parsed only.
Do not use this wire to admit Summary.
For each active Summary, V2 reads the captured Unix-second deadline from the
same transaction as the active generation, requiring an exact attempt match
for route, generation, channel, key, digest and size and matching current context
revision and binding. A missing/inconsistent binding refuses the whole snapshot.
Expiration at the authority still occurs when its snapshot transaction runs;
at equality the generation is retired. No claim is made for an offline cached
snapshot, clock skew, monotonicity, or earlier withdrawal observed by native.

V2 transport and decoder exist as explicit source-only opt-ins. The native
`HttpAutoWithdrawalSource` and journal still use V1, and `WithdrawalAdmission`
only permits replies and progress: no native deadline stop is scheduled. There
is no composed authenticated producer-to-native V2 admission path. Do not add Summary to the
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
scope/version. The isolated native fixture drives actual SummaryProducer and
Adapter output through the opt-in strict native decoder, verifies equivocation
and rollback rejection, and verifies Summary remains denied. These do **not**
cover Summary admission, delayed refresh,
playing expiry, receipt ordering or replacement through native. Follow the
existing `HOLOC-141-EVIDENCE.md` private-gate invocation and add executable
producer-to-native tests before seeking acceptance. No live journal, service,
credential, audio output, deployment, or release was touched.
