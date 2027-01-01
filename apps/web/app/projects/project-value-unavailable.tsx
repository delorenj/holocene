import React from "react";

/** No projection route is advertised until its owners supply an actual read contract. */
export function ProjectValueUnavailable() {
  return <section className="hub-panel" aria-labelledby="project-value-title">
    <div className="hub-panel-head"><h2 id="project-value-title">Root value and history</h2><span className="hub-tag is-stuck">Unknown</span></div>
    <div className="hub-panel-body">
      <p role="status">The value queue and current grade history are unavailable. This is not an empty queue.</p>
      <p>Pilot has not exposed the pinned human-root completion overlay (PX-59); Candystore has not exposed the revisioned value queue and history (CANDYS-97) or coherent ticket subtree spend (CANDYS-96).</p>
      <p>Completion, dismissal, operator grade, Grolf report, effort, outcome and spend remain unknown. No value, estimate or cost is inferred from a closed ticket or legacy story points.</p>
      <p>Read-only: viewing this panel does not grade, dismiss, evaluate or change lifecycle state.</p>
    </div>
  </section>;
}
