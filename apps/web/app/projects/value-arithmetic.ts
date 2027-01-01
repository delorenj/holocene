/** Presentation arithmetic only. Inputs are already-resolved current dispositions,
 * not producer DTOs; the caller must prove their identity, order and completeness. */
export type GradeInput =
  | { state: "grade"; value: number }
  | { state: "absent" | "pending" | "unknown" | "conflicted" };

type Grade = 1 | 2 | 3 | 4 | 5;
type CheckedGrade = { state: "grade"; value: Grade } | { state: "absent" | "pending" | "unknown" | "conflicted" | "invalid" };
export type ValueDisplay = {
  operator: CheckedGrade;
  grolf: CheckedGrade;
  state: "both" | "operator-only" | "grolf-only" | "ungraded" | "unknown";
  hindsight: number | null;
  provisional: boolean;
  discrepancy: boolean | null;
};

function check(input: unknown): CheckedGrade {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return { state: "invalid" };
  const item = input as Record<string, unknown>;
  switch (item.state) {
    case "grade":
      return typeof item.value === "number" && Number.isInteger(item.value) && item.value >= 1 && item.value <= 5
        ? { state: "grade", value: item.value as Grade } : { state: "invalid" };
    case "absent": case "pending": case "unknown": case "conflicted":
      // Reject contradictions instead of ignoring a value attached to an unresolved head.
      return "value" in item ? { state: "invalid" } : { state: item.state };
    default: return { state: "invalid" };
  }
}

export function valueDisplay(operatorInput: unknown, grolfInput: unknown): ValueDisplay {
  const operator = check(operatorInput);
  const grolf = check(grolfInput);
  const result = (state: ValueDisplay["state"], hindsight: number | null, provisional: boolean, discrepancy: boolean | null): ValueDisplay =>
    ({ operator, grolf, state, hindsight, provisional, discrepancy });
  if (!["grade", "absent"].includes(operator.state) || !["grade", "absent"].includes(grolf.state)) return result("unknown", null, false, null);
  if (operator.state === "grade" && grolf.state === "grade") return result("both", (2 * operator.value + grolf.value) / 3, false, Math.abs(operator.value - grolf.value) >= 2);
  if (operator.state === "grade") return result("operator-only", operator.value, false, null);
  if (grolf.state === "grade") return result("grolf-only", null, true, null);
  return result("ungraded", null, false, null);
}
