// The row under the picture: the item open now, then everything that goes with it, in groups (a character's
// sheet and views; a location's angles, then its views). Each tile opens its item in the studio; each group can end in
// "+", which makes a new, empty one and opens it. A file dropped on the row becomes a new view.
import { assetUrl } from "../../store.js";
import type { Tile, TileAdd, TileRowModel } from "./model.js";

function TileView({ tile }: { tile: Tile }) {
  return (
    <span className={`view-tile ${tile.current ? "is-on" : ""}`}>
      <button
        type="button"
        onClick={tile.onOpen}
        aria-current={tile.current ? "true" : undefined}
        title={tile.title || tile.label}
      >
        {tile.file ? <img src={assetUrl(tile.file)} alt="" /> : <span>No picture</span>}
        <small>{tile.label}</small>
      </button>
    </span>
  );
}

function AddTile({ add }: { add: TileAdd }) {
  const word = add.label.toLowerCase(),
    name = `Add ${/^[aeiou]/.test(word) ? "an" : "a"} ${word}`;
  return (
    <span className="view-tile view-add" title={add.title}>
      <button type="button" className="view-add-btn" onClick={add.onClick} aria-label={name} disabled={add.busy}>
        <span>{add.busy ? "…" : "+"}</span>
        <small>{add.label}</small>
      </button>
    </span>
  );
}

export function TileRow({ row }: { row: TileRowModel }) {
  return (
    <div className="views-row" data-drop={row.drop} aria-label={row.label}>
      {row.groups.map(g => (
        <span className="views-group" key={g.key}>
          {g.tiles.map(t => (
            <TileView key={t.key} tile={t} />
          ))}
          {g.add && <AddTile add={g.add} />}
        </span>
      ))}
    </div>
  );
}
