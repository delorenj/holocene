# HOLOC-118 pinned source audit

Manual source review of the 12 exact exported files from the `c69a8bb` private gate scratch, compared byte-for-byte with `git show` of the `BLOBS` revision and path in `run-private-gate.py`. The hashes below match the runner's export receipt. Review inspected source text, comments, literal defaults, JSON and documentation for embedded credentials or secret material; no embedded credential or secret value was identified. This is a human inspection verdict, not a guarantee that all secret formats are detectable. No live config, credential file, vault or service was read for this audit. The router/cache code reads externally supplied credentials at runtime, but those values are not present in the reviewed source blobs. Runtime source pins and their revision IDs are recorded in `BLOBS`.

| Blob path | SHA-256 |
|---|---|
| `bin/op-router` | `b2eba0b9efbb704815932daac6e5c54e4d3c4d61baa37dfdc3b02684fa75c1d4` |
| `bin/op-cache` | `e28d8858e548b4e755a5145e85174501e246c40f53f5cf8367349c5519d7c13c` |
| `tools/jev-clairic/bin/jev_session_digest.py` | `3223216af602389587b3dd0dc7700c6d9c8239e7fa474ca25954d0e826202665` |
| `gateway/platforms/base_auto_tts.py` | `ce36ba91da361cc042bda22d56c08149db802245ff7f004df83ed9ecf5602919` |
| `speech/synthesis/plugins.py` | `0d04efe06b18da1d2f3d3b995bf84db7f98facf5cb3bbbe9340524f55fe2b18d` |
| `plugins/tts/vox/__init__.py` | `000a8ec3e816de50b8608a3cd9a17f3410e7ec4a11a83ce03ad4b2d970424c69` |
| `car-set-voice/SKILL.md` | `ffdf8e579adb8ae8192c99625b3fe48b9c9e125b7349aa4f98051173f841f52c` |
| `car-set-voice/tool.json` | `525b51cde38db71ebe9bd370564754d1236e4e988e05f78264e071745f415c32` |
| `car-set-voice/scripts/set_voice.py` | `ca4344c240875f12ba74c6e4072119496643b8a36f16f997f04312a76a359258` |
| `car-set-model/SKILL.md` | `9abd9550f59c7174c0d12b7e3ef379b154ef82ae42fc5158a5f4777ab9dfb8dd` |
| `car-set-model/tool.json` | `66349d4545fc05803671ad6c41d99d546d0b722238f31659e48f9592c2118bfb` |
| `car-set-model/scripts/set_model.py` | `39596c22d389be992f3206ecd7b3e4c8e7376fd25019cec65b7178b5047a88ea` |
