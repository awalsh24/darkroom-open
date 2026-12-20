// Every delete in the studio asks the same way first: a character, a prop, a location, a view. Darkroom's own
// dialog, "Are you sure you want to delete this <noun>?", what it takes with it underneath, and a red Delete <noun>.
import { askConfirm } from "./ConfirmDialog.js";

export const confirmDelete = (noun: string, body?: string) =>
  askConfirm({
    title: `Are you sure you want to delete this ${noun}?`,
    body,
    confirmLabel: `Delete ${noun}`,
    danger: true,
  });
