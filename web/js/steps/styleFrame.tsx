// Style Frame (December v2): its own step after Locations, mirroring the Locations studio exactly (groups,
// angles, "+ style frame") instead of a single card. Moving it here, after Characters and Locations instead of
// before them, is the point: a style frame can now attach the real character sheets, the real location's still and
// any props as actual pictures (server/prompts/compose.ts), instead of redescribing them in the style frame's own
// words - the one picture picked among the options (Generate again, Earlier version, Use this version, then Approve) is
// grounded in the film's own cast and places, not guessed from the style bible alone. Several style frames are
// allowed (e.g. a claymation main style and a live-action insert), each with its own angles, the same way a
// location can have angles.
import { groupItems, groupRoot, styleFrameDone, styleFramesInOrder } from "/shared/frames.js";
import { assetUrl } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { AssetEditor } from "../components/AssetEditor.js";
import { deleteSetting } from "../components/CardHead.js";
import { BulkBar } from "../components/studio/BulkBar.js";
import { StudioEmpty, PlaceIcon } from "../components/studio/StudioEmpty.js";
import { StudioPage } from "../components/studio/StudioPage.js";
import { locationBulkItem, locationWorking } from "../components/studio/models/location.js";
import { fillStyleFrames } from "../components/frameActions.js";
import { AssetStrip } from "../workspace/AssetStrip.js";
import { pictureStatus } from "../workspace/status.js";
import { addAngle, addStyleFrame, pick } from "../workspace/actions.js";
import type { Film } from "../../../shared/types.js";

export const key = "style";
export const title = "Style Frame";
export const done = (p: Film) => styleFrameDone(p);

export function Page() {
  const p = useFilm(),
    { pick: picked } = useStore(),
    all = styleFramesInOrder(p),
    groups = [...new Map(all.map(l => [groupRoot(p, l).id, groupRoot(p, l)])).values()],
    sel = all.find(l => `loc:${l.id}` === picked.style) || all[0];
  const strip = (
    <AssetStrip
      label="Style Frame"
      selected={sel ? `loc:${sel.id}` : ""}
      onPick={k => pick("style", k)}
      groups={[
        ...groups.map(g => ({
          label: g.name,
          items: groupItems(p, all, g).map(l => ({
            key: `loc:${l.id}`,
            name: l.id === g.id ? "Main" : l.name.replace(`${g.name}: `, ""),
            src: l.still.file ? assetUrl(l.still.file) : null,
            label: "No picture",
            mark: { status: pictureStatus("loc", l, l.still), what: "Picture" },
            attach: l.still.file ? `loc:${l.id}` : null,
            remove: { label: `Delete ${l.name}`, onClick: () => deleteSetting(l) },
          })),
          add: {
            label: "+ angle",
            onClick: () => {
              const id = addAngle(g.id);
              if (id) pick("style", `loc:${id}`);
            },
          },
        })),
        {
          label: "New",
          items: [],
          add: { label: "+ style frame", onClick: () => pick("style", `loc:${addStyleFrame()}`) },
        },
      ]}
    />
  );
  return (
    <StudioPage
      title={title}
      strip={strip}
      bulk={
        <BulkBar
          batchKey="fill:style"
          noun={["style frame picture", "style frame pictures"]}
          items={all.map(locationBulkItem)}
          isWorking={locationWorking}
          onFill={fillStyleFrames}
        />
      }
    >
      {sel ? (
        <div className="studio-card">
          <AssetEditor key={sel.id} target={{ kind: "loc", id: sel.id }} />
        </div>
      ) : (
        <StudioEmpty
          icon={<PlaceIcon />}
          title="No style frame yet"
          body="Claude writes this once you two have settled the look, now that the characters and locations it can show are already built: the lead in the film's key location, at a real story moment, under the film's main light."
          action={{ label: "+ Add a style frame", onClick: () => pick("style", `loc:${addStyleFrame()}`) }}
        />
      )}
    </StudioPage>
  );
}
