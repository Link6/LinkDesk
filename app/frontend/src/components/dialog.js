export const el = (id) => document.getElementById(id)
export const closeDialog = (event) => event.currentTarget.closest('dialog').close()

export function dialog(id) {
  const element = el(id)
  if (!(element instanceof HTMLDialogElement)) throw Error('Missing dialog #' + id)
  return element
}
