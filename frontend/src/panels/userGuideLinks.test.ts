import { describe, expect, it } from 'vitest';
import { guideLinkTarget } from './UserGuide';

describe('USER GUIDE links', () => {
  it('a chapter or section link stays in the panel — on Windows the app is https://juce.backend/, not a website', () => {
    for (const guide of ['https://juce.backend/guide/StruKture-User-Guide.html', 'juce://juce.backend/guide/StruKture-User-Guide.html', 'http://localhost:5173/guide/StruKture-User-Guide.html']) {
      expect(guideLinkTarget(`${guide}#resolume-arena-browser-and-timeline`, guide)).toBe('panel');
      expect(guideLinkTarget('#top', guide)).toBe('panel');
      expect(guideLinkTarget('https://github.com/coleworldla/StruKture/releases', guide)).toBe('browser');
      expect(guideLinkTarget('https://github.com/coleworldla/StruKture/blob/main/docs/TEMPO_WORKFLOW.md#moving-the-grid', guide)).toBe('browser');
    }
  });
});
