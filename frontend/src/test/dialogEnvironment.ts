// jsdom has the dialog element but no top layer. Real focus/inertness is checked in the browser.
export function mockNativeDialog() {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
}
