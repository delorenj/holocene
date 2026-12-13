type Json = Record<string, unknown>;
const record = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const nullable = (v: unknown) => v === null || typeof v === "string";
const date = (v: unknown) => str(v) && Number.isFinite(Date.parse(v));
const list = (body: Json, key: string): Json[] => {
  if (!Array.isArray(body[key]) || !(body[key] as unknown[]).every(record)) throw new Error("malformed");
  return body[key] as Json[];
};
const requireAll = (ok: boolean) => { if (!ok) throw new Error("malformed"); };

/** A bad record invalidates its section; never silently turn malformed records into empty or available. */
export function projectDetailPart(part: string, value: unknown): unknown {
  if (!record(value)) throw new Error("malformed");
  const body = value;
  switch (part) {
    case "guidance":
      requireAll(typeof body.tone === "string" && ["direct", "supportive", "formal"].includes(body.tone) && typeof body.detail === "string" && ["concise", "expanded"].includes(body.detail) && str(body.capability));
      return { tone: body.tone, detail: body.detail, capability: body.capability };
    case "walkthrough": {
      const steps = list(body, "steps");
      requireAll(record(body.answers) && record(body.charter) && (body.charter.version === null || (Number.isSafeInteger(body.charter.version) && (body.charter.version as number) > 0)) && steps.every(s => str(s.id) && str(s.title) && str(s.say)));
      return { steps: steps.map(s => ({ id: s.id, title: s.title, answered: Object.hasOwn(body.answers as Json, s.id as string) })), charter_version: (body.charter as Json).version };
    }
    case "setup": {
      const outcomes = list(body, "outcomes");
      requireAll(outcomes.every(s => str(s.card) && str(s.outcome) && nullable(s.code) && date(s.at)));
      return { outcomes: outcomes.map(s => ({ card: s.card, outcome: s.outcome, code: s.code, at: s.at })) };
    }
    case "friction": {
      const items = list(body, "items");
      requireAll(items.every(s => str(s.id) && str(s.kind) && str(s.area) && str(s.severity) && str(s.priority) && str(s.status) && date(s.created)));
      return { items: items.map(s => ({ id: s.id, kind: s.kind, area: s.area, severity: s.severity, priority: s.priority, status: s.status, created: s.created })) };
    }
    case "digest":
      requireAll(nullable(body.body) && nullable(body.created) && nullable(body.generated_by) && typeof body.stale === "boolean" && (body.created === null || date(body.created)));
      return { body: body.body, created: body.created, generated_by: body.generated_by, stale: body.stale };
    case "chat": {
      const messages = list(body, "messages");
      requireAll(messages.every(m => str(m.id) && typeof m.role === "string" && ["client", "assistant", "note"].includes(m.role) && typeof m.content === "string" && date(m.created)));
      return { messages: messages.filter(m => m.role !== "note").map(m => ({ id: m.id, role: m.role, content: m.content, created: m.created })) };
    }
    default: throw new Error("unsupported");
  }
}
