export function deviceTemplate() {
  return `<section class="spoon-devices">
    <div class="device-roster spoon-card-stack">
      <div class="devices-list" aria-label="Devices"></div>
      <spoon-button variant="panel" class="device-add" id="add-device">Add device</spoon-button>
    </div>
    <form class="device-create spoon-form" layout="inline" hidden><input class="spoon-panel-input" id="device-name" name="device-name" type="text" placeholder="Device name" aria-label="Device name" required autocomplete="off"><button class="spoon-panel-submit" type="submit"><span class="spoon-panel-inner">Continue<svg class="spoon-panel-icon" viewBox="0 0 24 24" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" d="M5 12h14 M13 6l6 6-6 6"/></svg></span></button></form><small class="devices-footnote"></small>
    <dialog class="device-remove-dialog" aria-labelledby="device-remove-title" aria-describedby="device-remove-help">
      <h3 id="device-remove-title">Delete device?</h3>
      <p id="device-remove-help">Deleting <strong></strong> revokes its Spoon access. To connect it again, add it as a new device and reinstall its extension.</p>
      <p class="device-remove-status" role="status" hidden></p>
      <div class="device-remove-actions">
        <spoon-button variant="panel" class="device-remove-cancel">Cancel</spoon-button>
        <spoon-button variant="panel" class="device-remove-confirm">Delete device</spoon-button>
      </div>
    </dialog>
  </section>`;
}
