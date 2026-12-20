// Locations: the same studio as Characters. The selected location fills the window (picture on the left,
// prompt on the right) and every location runs along the bottom, grouped by place, each angle under the location it's
// an angle of.
import { groupItems, groupRoot, settingsInOrder } from "/shared/frames.js";
import { assetUrl } from "../store.js";
import { useFilm, useStore } from "../react/useFilm.js";
import { AssetEditor } from "../components/AssetEditor.js";
import { deleteSetting } from "../components/CardHead.js";
import { BulkBar } from "../components/studio/BulkBar.js";
import { StudioEmpty, PlaceIcon } from "../components/studio/StudioEmpty.js";
import { StudioPage } from "../components/studio/StudioPage.js";
import { locationBulkItem, locationWorking } from "../components/studio/models/location.js";
import { fillLocations } from "../components/frameActions.js";
import { AssetStrip } from "../workspace/AssetStrip.js";
import { pictureStatus } from "../workspace/status.js";
import { addAngle, addLocation, pick } from "../workspace/actions.js";
import { settingsDone } from "./frames/Settings.js";
import type { Film } from "../../../shared/types.js";

export const key = "locations";
export const title = "Locations";
export const done = (p: Film) => settingsDone(p);

export function Page() {
  const p = useFilm(),
    { pick: picked } = useStore(),
    all = settingsInOrder(p).filter(l => !l.anchor),
    groups = [...new Map(all.map(l => [groupRoot(p, l).id, groupRoot(p, l)])).values()],
    sel = all.find(l => `loc:${l.id}` === picked.locations) || all[0];
  const strip = (
    <AssetStrip
      label="Locations"
      selected={sel ? `loc:${sel.id}` : ""}
      onPick={k => pick("locations", k)}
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
              if (id) pick("locations", `loc:${id}`);
            },
          },
        })),
        {
          label: "New",
          items: [],
          add: { label: "+ location", onClick: () => pick("locations", `loc:${addLocation()}`) },
        },
      ]}
    />
  );
  return (
    <StudioPage
      title="Locations"
      strip={strip}
      bulk={
        <BulkBar
          batchKey="fill:loc"
          noun={["location picture", "location pictures"]}
          items={all.map(locationBulkItem)}
          isWorking={locationWorking}
          onFill={fillLocations}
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
          title="No locations yet"
          body="Add the first place, or ask Claude to add them to the plan."
          action={{ label: "+ Add a location", onClick: () => pick("locations", `loc:${addLocation()}`) }}
        />
      )}
    </StudioPage>
  );
}
