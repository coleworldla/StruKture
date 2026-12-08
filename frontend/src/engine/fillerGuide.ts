/** USER GUIDE › 3. Set list › FILLER slots — punt when a track has no visuals — its anchor [0.58.0] */
export const FILLER_GUIDE = 'filler-slots--punt-when-a-track-has-no-visuals-0580';

/** Open the USER GUIDE at FILLER slots (SET LIST and Settings close, so the guide is in view and not under the drawer). */
export function openFillerGuide(): void {
  void import('@/store/app').then((m) => {
    const app = m.useApp.getState();
    if (app.drawer) app.toggleDrawer();
    app.openSettings(false);
  });
  void import('@/panels/UserGuide').then((m) => m.openUserGuide(FILLER_GUIDE));
}
