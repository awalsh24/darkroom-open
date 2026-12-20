// Budget: the budget, then what's spent and the estimate to finish, then what that leaves (or how far over). The
// numbers follow the budget as typed, so a new budget's effect shows before applying.
import { money } from "../../util.js";
import { budgetOf } from "../../budget.js";
import type { Film } from "../../../../shared/types.js";
import { capOf, type PageProps } from "./draft.js";

export function Budget({ draft, change, film: p }: PageProps & { film: Film }) {
  const b = budgetOf(p, capOf(draft.budget)),
    left = b.cap - b.spent - b.ahead;
  return (
    <section className="fs-sec" aria-labelledby="fs-budget">
      <h3 id="fs-budget">Budget</h3>
      <div className="fs-ledger">
        <label className="fs-row fs-row-edit">
          <span>Budget</span>
          <span className="fs-money-inp">
            <span aria-hidden="true">$</span>
            <input
              type="text"
              inputMode="numeric"
              value={draft.budget}
              onChange={e => change({ budget: e.target.value.replace(/[^0-9]/g, "") })}
              aria-label="Budget in dollars"
            />
          </span>
        </label>
        <div className="fs-row">
          <span>Spent</span>
          <b>{money(b.spent)}</b>
        </div>
        <div className="fs-row">
          <span>Estimated to finish</span>
          <b>{money(b.ahead)}</b>
        </div>
        <div className={`fs-row fs-total ${b.over ? "is-over" : ""}`}>
          <span>{b.over ? "Over budget by" : "Left after finishing"}</span>
          <b>{money(Math.abs(left))}</b>
        </div>
      </div>
    </section>
  );
}
