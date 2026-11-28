"""HOLOC-70 contract fixture: Bloodbank's own gateway fact builders for one frozen Holocene row.

Reads the row on stdin, prints the command id and real lifecycle envelopes (queued, running, answered,
execution-uncertain, completed, and a spoofed answer) as JSON. BLOODBANK_SRC names a Bloodbank source tree.
The suite's conftest supplies its Hermes stubs; nothing here connects anywhere.
"""
import json
import os
import sys

SRC = os.environ["BLOODBANK_SRC"]
sys.path[:0] = [f"{SRC}/services/hermes-gateway/tests", f"{SRC}/services/agent-hooks", f"{SRC}/services/hermes-gateway"]
import conftest  # noqa: F401,E402  (Hermes stubs)
from core.review_feedback import build_command  # noqa: E402
from bloodbank_hermes_gateway.contract import (  # noqa: E402
    Invocation, final_answer_event, queued_event, started_events, terminal_events,
)

row = json.load(sys.stdin)
command = build_command(row)
invocation = Invocation.from_envelope(command, row["recipient"], "feedback")
out = {
    "command_id": command["command_id"],
    "queued": queued_event(invocation),
    "running": started_events(invocation)[1],
    "answered": final_answer_event(invocation, role="assistant", final_answer=True, text="Native review answer: spacing fixed.",
                                   native_session_id="observed-session", native_turn_id="observed-turn"),
    "uncertain": terminal_events(invocation, outcome="failure", failure_code="feedback_execution_uncertain")[0],
    "completed": terminal_events(invocation, outcome="success")[0],
}
spoof = json.loads(json.dumps(out["answered"], default=str))
spoof.update(id="00000000-0000-4000-8000-0000000000aa", producer="hermes-agent:someone-else")
spoof["data"]["text"] = "forged"
out["spoof"] = spoof
print(json.dumps(out, default=str))
