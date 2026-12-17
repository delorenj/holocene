# Private complete watcher gate (HOLOC-118, work in progress)

Run from this checkout with `TMPDIR` set to a private scratch directory:

```sh
TMPDIR=/path/to/private/scratch heavy /usr/bin/python3 -B services/inbox-watcher/run-private-gate.py
```

The runner exports allowlisted committed Git blobs from the local source repositories at the revisions in `BLOBS`; missing objects fail the run rather than replacing real integrations. These temporary source pins are for reproducibility, not deployed dependencies. `/usr/bin/python3` and its system packages (including PyYAML), bubblewrap and Git are prerequisites. The full tracked tree is snapshotted without untracked/ignored files; the snapshot is mounted read-only. HOME, XDG and temporary data are fresh, writable, and isolated; `--unshare-user --unshare-net --unshare-pid` isolates subprocess networking and lifecycle. Loopback is private and hosts synthetic HTTP services, not host services. Environment is cleared. No host HOME, credentials or live service sockets are mounted. The scratch directory is retained for diagnosis and must be handled as private test output.

`test_inbox_watcher` sets its fallback voice explicitly; the crash suite no longer replaces the shared Vox HTTP server during discovery. Tests with explicit mocks still use them; Jev, router, skill scripts and Hermes/Vox source checks use the exported real source. The real live registry check `Pipeline.test_17_pad_tiles_are_all_routable` skips when no live registry is provided: mounting that registry would contradict this gate's isolation and a synthetic registry would not establish live routing. The other previously conditional checks use the exported sources. No new skips or weakened assertions were added. A green exit with this live-registry skip is not evidence of live registry correctness.

The fixture now joins its watcher pools and drains facts before restoring shared logs and mocks. A regression holds the `atb-only-line` follow-up dispatch after its command and releases it during fixture shutdown. The source-entrypoint tests currently hardcode `/home/delorenj/.hermes` (`test_voice_adapter_entrypoints.py`); only the selected exported source files are mounted there, not that host directory. The runner first checks the namespace environment, host paths, read-only source mounts and private loopback; it prints each export's SHA-256. These checks do not establish live routing or authorize HOLOC-109 audio withdrawal or deletion. See the checkpoint for run history and review status.
