import { compareBudget } from "./plan-file.js";
import { h, sizes } from "./display.js";

const constraints = ["CPU", "메모리", "복제본 상한"];

// Add back this deployment's planned requests exactly once. Every other
// deployment, including edits to other rows, stays at its planned size.
export function capacity(data, plan, target, budgets) {
  const balance = compareBudget(plan, budgets);
  if (balance.every((value) => value === null)) return null;
  const selected = plan.rows.find((row) => row.name === target);
  if (!selected) throw new RangeError("계산할 배포를 확인하세요.");
  const available = balance.map((value, index) =>
    value === null ? null : value + selected.to[index],
  );
  // A negative balance after removal has no feasible solution. This is
  // different from a valid plan in which the maximum replica count is zero.
  const exceeded = constraints
    .slice(0, 2)
    .filter((_, index) => available[index] !== null && available[index] < 0);
  if (exceeded.length) return { exceeded, options: [] };
  const options = Object.entries(data.profiles).map(([profile, requests]) => {
    const limits = available.map((value, index) =>
      value === null ? Infinity : Math.floor(value / requests[index]),
    );
    limits.push(data.maxReplicas);
    const replicas = Math.min(...limits);
    const binding = constraints.filter(
      (_, index) => limits[index] === replicas,
    );
    const remaining = available.map((value, index) =>
      value === null ? null : value - replicas * requests[index],
    );
    return { profile, replicas, binding, remaining };
  });
  return { exceeded, options };
}

export function renderCapacity(target, result) {
  const heading = `<h3>${h(target)} · 예산 안의 최대 복제본 수</h3>`;
  if (result.exceeded.length) {
    return (
      heading +
      `<p class="over">다른 배포만으로 ${result.exceeded.join("·")} 예산을 초과합니다. 이 배포를 0개로 줄여도 맞출 수 없습니다.</p>`
    );
  }
  const items = result.options.map(
    ({ profile, replicas, binding, remaining }) => {
      const spare = remaining
        .map((value, index) =>
          value === null
            ? ""
            : index
              ? "메모리 " + value + " MiB"
              : "CPU " + value + "m",
        )
        .filter(Boolean);
      const button =
        replicas === 0
          ? "<strong>최대 0개</strong>"
          : `<button data-capacity="${h(profile)}" aria-label="${h(sizes[profile])} ${replicas}개로 계산">${replicas}개로 계산</button>`;
      return `<li><div><b>${h(sizes[profile])} · ${binding.join("·")} 기준</b>
      <span>${spare.join(" / ")} 남음</span></div>${button}</li>`;
    },
  );
  return (
    heading +
    `<p class="minor muted">다른 배포의 계획을 유지하고 입력한 예산만 비교합니다. 수량을 누르면 이 창의 계획만 바뀝니다.</p><ul>${items.join("")}</ul>`
  );
}
