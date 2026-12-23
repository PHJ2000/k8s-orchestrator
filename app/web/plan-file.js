// Resource plans are local simulations. Export only editable quantities and
// the server's opaque comparison value, never the raw desk or a review ticket.
const format = "naru-resource-plan/1";
const budgetLimit = 1_000_000_000;
export const fileLimit = 256 * 1024;

function shape(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

export function parseBudgets(values) {
  if (
    !Array.isArray(values) ||
    values.length !== 2 ||
    values.some(
      (value) =>
        value !== null &&
        (!Number.isInteger(value) || value < 0 || value > budgetLimit),
    )
  ) {
    throw new RangeError(
      "예산은 0~1,000,000,000 사이의 정수로 입력하거나 비우세요.",
    );
  }
  return values;
}

export function compareBudget(result, budgets) {
  return parseBudgets(budgets).map((limit, index) =>
    limit == null ? null : limit - result.after[index],
  );
}

export function saveDraft(data, edits, budgets) {
  return JSON.stringify({
    format,
    namespace: data.namespace,
    at: data.at,
    baseline: data.resourceBaseline,
    budgets: parseBudgets(budgets),
    edits: Array.from(edits, ([name, { replicas, profile }]) => ({
      name,
      replicas,
      profile,
    })),
  });
}

export function validateTarget({ profiles, maxReplicas }, next) {
  if (
    !Number.isInteger(next.replicas) ||
    next.replicas < 0 ||
    next.replicas > maxReplicas ||
    typeof next.profile !== "string" ||
    !Object.hasOwn(profiles, next.profile)
  ) {
    throw new RangeError("복제본 수와 자원 크기를 확인하세요.");
  }
}

export function readDraft(data, text) {
  const invalid = "나루에서 저장한 자원 계획 JSON을 선택하세요.";
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(invalid);
  }
  if (
    !shape(doc, [
      "format",
      "namespace",
      "at",
      "baseline",
      "budgets",
      "edits",
    ]) ||
    doc.format !== format ||
    !Array.isArray(doc.edits) ||
    doc.edits.length > 1000 ||
    typeof doc.at !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(doc.at) ||
    !Number.isFinite(Date.parse(doc.at)) ||
    new Date(doc.at).toISOString() !== doc.at.replace("Z", ".000Z") ||
    typeof doc.baseline !== "string" ||
    !/^[a-f0-9]{64}$/.test(doc.baseline)
  )
    throw new Error(invalid);
  if (
    doc.namespace !== data.namespace ||
    doc.baseline !== data.resourceBaseline
  ) {
    throw new Error(
      "조회한 배포 구성이나 작업 공간이 달라졌습니다. 최신 목록에서 새 계획을 만드세요.",
    );
  }
  const managed = new Map(
    data.items
      .filter((item) => item.current)
      .map((item) => [item.name, item.current]),
  );
  const edits = new Map();
  for (const item of doc.edits) {
    if (
      !shape(item, ["name", "replicas", "profile"]) ||
      !managed.has(item.name) ||
      edits.has(item.name) ||
      typeof item.profile !== "string"
    )
      throw new Error(invalid);
    const { name, replicas, profile } = item;
    validateTarget(data, item);
    const current = managed.get(name);
    if (profile === current.profile && replicas === current.replicas)
      throw new Error(invalid);
    edits.set(name, { replicas, profile });
  }
  return { edits, budgets: parseBudgets(doc.budgets), at: doc.at };
}
