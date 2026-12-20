// Models: which model makes each tier's clips, with its price per second (from the model list on the server) and how
// many shots use the tier, and the avoid list, which only some models take.
import { DEFAULT_ROUTES, routeNeedsLastFrame, routeOf } from "/shared/clips.js";
import { useStore } from "../../react/useFilm.js";
import { Select } from "../../ui/Surface.js";
import type { Film } from "../../../../shared/types.js";
import { ROUTES, type PageProps } from "./draft.js";

interface ClipModel {
  label: string;
  perSecond: number;
  resolutions?: Record<string, number>;
  takesAvoidList?: boolean;
  takesLastFrame?: boolean;
}

const rate = (n: number) => `$${Number(n).toFixed(3).replace(/0$/, "")}/s`;
// A model's price per second; by resolution when it has more than one.
const priceText = (m: ClipModel): string =>
  m.resolutions
    ? Object.entries(m.resolutions)
        .map(([res, n]) => `${rate(n)} at ${res}`)
        .join(", ")
    : rate(m.perSecond);

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function Models({ draft, change, film: p }: PageProps & { film: Film }) {
  const models: Record<string, ClipModel> = useStore().health?.clipModels || {},
    takers = Object.values(models)
      .filter(m => m.takesAvoidList)
      .map(m => m.label);
  return (
    <>
      <section className="fs-sec" aria-labelledby="fs-clip-models">
        <h3 id="fs-clip-models">Clip models</h3>
        <div className="fs-tiers">
          {ROUTES.map(([route, name]) => {
            const n = p.shots.filter(s => routeOf(s) === route).length,
              // A model that can't take a last frame isn't offered where shots land on one.
              ends = routeNeedsLastFrame(route, p.shots);
            return (
              <label className="fs-tier" key={route}>
                <span className="fs-tier-name">
                  {name}
                  <small>{plural(n, "shot")}</small>
                </span>
                <Select
                  aria-label={`Model for ${name}`}
                  value={draft.models[route]}
                  onChange={e => change({ models: { ...draft.models, [route]: e.target.value } })}
                >
                  {Object.entries(models)
                    .filter(([, m]) => m.takesLastFrame || !ends)
                    .map(([key, m]) => (
                      <option key={key} value={key}>
                        {`${m.label} · ${priceText(m)}${key === DEFAULT_ROUTES[route] ? " (default)" : ""}`}
                      </option>
                    ))}
                </Select>
              </label>
            );
          })}
        </div>
      </section>
      <section className="fs-sec">
        <h3>
          <label htmlFor="fs-avoid">Avoid list</label>
        </h3>
        <p className="note">{takers.length ? `Only ${takers.join(" and ")} use it.` : "No model uses it."}</p>
        <textarea
          className="inp"
          rows={3}
          value={draft.negative}
          placeholder="Darkroom's default"
          onChange={e => change({ negative: e.target.value })}
          id="fs-avoid"
        />
      </section>
    </>
  );
}
