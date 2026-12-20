// Characters: the studio, as Locations. The selected item fills the window and everything runs along the
// bottom: the film's look pictures first, then the cast, then the props. The style words live in Film settings.
import { castOf, MAIN, nameOf } from "/shared/cast.js";
import { lookCards, lookDone } from "/shared/frames.js";
import { assetUrl, edit, P, type PanelTarget } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { AssetEditor } from "../components/AssetEditor.js";
import { BulkBar } from "../components/studio/BulkBar.js";
import { StudioPage } from "../components/studio/StudioPage.js";
import { locationBulkItem, locationWorking } from "../components/studio/models/location.js";
import { sheetBulkItems, sheetWorking } from "../components/studio/models/sheet.js";
import { AssetStrip } from "../workspace/AssetStrip.js";
import { pictureStatus, sheetStatus } from "../workspace/status.js";
import { addCharacter, pick } from "../workspace/actions.js";
import type { Film } from "../../../shared/types.js";
import { charactersDone, confirmRemoveCharacter, confirmRemoveProp } from "./characters.js";

export const key = "characters";
export const title = "Characters";
export const done = (p: Film) => lookDone(p) && charactersDone(p);

function addProp() {
  const p = P(),
    id = `prop-${Date.now().toString(36)}`;
  edit(
    () => {
      p.props = [...(p.props || []), { id, name: "New prop", desc: "", sheet: null, versions: [] }];
    },
    { rerender: true },
  );
  return id;
}

export function Page() {
  const p = useFilm(),
    { pick: picked } = useStore(),
    cast = castOf(p),
    props = p.props || [],
    looks = lookCards(p),
    choice = picked.characters || `char:${cast[0].id}`,
    [kind, id] = choice.split(/:(.*)/);
  // Anything else, including an old pick of the style words (now in Film settings), opens the lead.
  let target: PanelTarget = { kind: "char", id: String(cast[0].id) };
  if (kind === "prop" && props.some(x => x.id === id)) target = { kind: "prop", id };
  else if (kind === "loc" && looks.some(l => l.id === id)) target = { kind: "loc", id };
  else if (kind === "char" && cast.some(c => String(c.id) === id)) target = { kind: "char", id };
  const selected = `${target.kind}:${target.id}`;
  const strip = (
    <AssetStrip
      label="Look, characters and props"
      selected={selected}
      onPick={k => pick("characters", k)}
      groups={[
        // Look pictures, when the film has any.
        ...(looks.length
          ? [
              {
                label: "Look",
                items: looks.map(l => ({
                  key: `loc:${l.id}`,
                  name: l.name,
                  src: l.still.file ? assetUrl(l.still.file) : null,
                  mark: { status: pictureStatus("loc", l, l.still), what: "Picture" },
                  attach: l.still.file ? `loc:${l.id}` : null,
                })),
              },
            ]
          : []),
        {
          label: "Characters",
          items: cast.map(c => ({
            key: `char:${c.id}`,
            name: nameOf(c),
            src: c.sheet ? assetUrl(c.sheet) : null,
            label: "No sheet",
            mark: { status: sheetStatus(c), what: "Sheet" },
            attach: c.sheet ? `sheet:${c.id}` : null,
            remove:
              c.id === MAIN
                ? undefined
                : { label: `Delete ${nameOf(c)}`, onClick: () => confirmRemoveCharacter(p, String(c.id)) },
          })),
          add: { label: "+ character", onClick: () => pick("characters", `char:${addCharacter()}`) },
        },
        {
          label: "Props",
          items: props.map(x => ({
            key: `prop:${x.id}`,
            name: x.name,
            src: x.sheet ? assetUrl(x.sheet) : null,
            label: "No sheet",
            mark: { status: sheetStatus(x), what: "Sheet" },
            attach: x.sheet ? `file:${x.sheet}` : null,
            remove: { label: `Delete ${x.name}`, onClick: () => confirmRemoveProp(p, x) },
          })),
          add: { label: "+ prop", onClick: () => pick("characters", `prop:${addProp()}`) },
        },
      ]}
    />
  );
  return (
    <StudioPage
      title="Characters"
      strip={strip}
      bulk={
        <BulkBar
          batchKey="fill:sheets"
          noun={["picture", "pictures"]}
          items={[...looks.map(locationBulkItem), ...sheetBulkItems(p)]}
          isWorking={k => (k.startsWith("loc:") ? locationWorking(k) : sheetWorking(k))}
        />
      }
    >
      <div className="studio-card">
        <AssetEditor key={selected} target={target} />
      </div>
    </StudioPage>
  );
}
