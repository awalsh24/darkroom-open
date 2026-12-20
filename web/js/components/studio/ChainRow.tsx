// A shot's frame chain under its picture: start, up to 3 middles, then its last frame if it has one.
// Each tile opens its full editor; a chain-link icon between two tiles says whether the one after it is wired into
// Animate (unlinking keeps the picture, it just isn't sent); "+" on a gap inserts a new middle frame there.
import { assetUrl } from "../../store.js";
import type { ChainGap, ChainRowModel, Tile, TileAdd } from "./model.js";

function ChainTile({ tile }: { tile: Tile }) {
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
      {tile.onDelete && (
        <button
          type="button"
          className="chain-tile-x"
          onClick={e => {
            e.stopPropagation();
            tile.onDelete?.();
          }}
          title={tile.deleteTitle || `Delete ${tile.label.toLowerCase()}`}
          aria-label={`Delete ${tile.label.toLowerCase()}`}
        >
          ✕
        </button>
      )}
    </span>
  );
}

function Gap({ gap }: { gap: ChainGap }) {
  if (!gap.onToggleLink && !gap.onAdd) return null;
  return (
    <span className="chain-gap">
      {gap.onToggleLink && (
        <button
          type="button"
          className={`chain-link ${gap.linked === false ? "is-off" : ""}`}
          onClick={gap.onToggleLink}
          aria-pressed={gap.linked !== false}
          title={
            gap.linked === false
              ? "Unlinked: not sent to Animate. Click to link it back in."
              : "Linked: sent to Animate. Click to unlink."
          }
        >
          {gap.linked === false ? "⛓​✕" : "⛓"}
        </button>
      )}
      {gap.onAdd && (
        <button type="button" className="chain-add" onClick={gap.onAdd} title={gap.addTitle} aria-label={gap.addTitle}>
          +
        </button>
      )}
    </span>
  );
}

function TailAdd({ add }: { add: TileAdd }) {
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

export function ChainRow({ row }: { row: ChainRowModel }) {
  return (
    <div className="chain-row" data-drop={row.drop} aria-label={row.label}>
      {row.tiles.map((t, i) => (
        <span className="chain-item" key={t.key}>
          {i > 0 && <Gap gap={row.gaps[i - 1]} />}
          <ChainTile tile={t} />
        </span>
      ))}
      {row.tail?.addMid && (
        <button
          type="button"
          className="chain-add chain-add-tail"
          onClick={row.tail.addMid.onClick}
          title={row.tail.addMid.title}
          aria-label={row.tail.addMid.title}
        >
          +
        </button>
      )}
      {row.tail?.addLast && <TailAdd add={row.tail.addLast} />}
    </div>
  );
}
