/** USER GUIDE › Show preparation checklist › SHOW CHECK — is the show ready? — its anchor [0.39.0] */
export const SHOW_CHECK_GUIDE = 'show-check--is-the-show-ready';

/** Open the USER GUIDE at SHOW CHECK (Settings closes so the guide is in view). */
export function openShowCheckGuide(): void {
  void import('@/store/app').then((m) => m.useApp.getState().openSettings(false));
  void import('@/panels/UserGuide').then((m) => m.openUserGuide(SHOW_CHECK_GUIDE));
}
