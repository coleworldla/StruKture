export const ARENA_TIMELINE = {
  id: 1, name: { id: 2, valuetype: 'ParamString', value: 'Tour' },
  decks: [{ id: 10, name: { value: 'Show' }, selected: { id: 11, valuetype: 'ParamTrigger', value: true } }],
  columns: [{ id: 21, name: { value: 'Intro' } }, { id: 22, name: { value: 'Column #' } }],
  video: { effects: [{ id: 300, name: 'Exposure', bypassed: { id: 301, valuetype: 'ParamBoolean', value: false }, params: { Amount: { id: 302, valuetype: 'ParamRange', min: -10, max: 10, value: 0 } } }] },
  layers: [null, {
    id: 100, name: { value: 'Layer #' }, video: { opacity: { id: 101, valuetype: 'ParamRange', min: 0, max: 1, value: 0.7 }, effects: [] },
    clips: [null, {
      id: 200, name: { value: 'Pulse' }, transporttype: { id: 201, valuetype: 'ParamChoice', value: 'Timeline', options: ['Timeline', 'BPM Sync', 'SMPTE'] },
      transport: { position: { id: 202, valuetype: 'ParamRange', min: 0, max: 2000, value: 0 }, controls: { playdirection: { id: 203, valuetype: 'ParamChoice', value: '>', options: ['<', '||', '>'] } } },
      video: { fileinfo: { duration_ms: 2000 }, opacity: { id: 204, valuetype: 'ParamRange', min: 0, max: 1, value: 0.5 }, effects: [
        { id: 210, name: 'Exposure', bypassed: { id: 211, valuetype: 'ParamBoolean', value: false }, params: { Amount: { id: 212, valuetype: 'ParamRange', min: -10, max: 10, value: 5 } } },
        { id: 220, name: 'Exposure', bypassed: null, params: { Amount: { id: 222, valuetype: 'ParamRange', min: -10, max: 10, value: -5 } } },
        { id: 230, name: 'Colorize', bypassed: { id: 231, valuetype: 'ParamBoolean', value: false }, params: { Color: { id: 232, valuetype: 'ParamColor', value: '#cc8844ff' } } },
      ] },
    }],
  }],
};
export const ARENA_STATIC = Object.fromEntries(['101', '201', '202', '203', '204', '211', '212', '222', '231', '232', '301', '302'].map(id => [id, 'static']));
