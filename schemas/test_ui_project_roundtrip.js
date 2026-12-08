'use strict';

// The .struk project contract (schemas/project-contract.js): save, open and normalize round-trip.
const assert = require('node:assert/strict');
const contract = require('./project-contract.js');

function main() {
const project = {
  name: 'Round Trip',
  cues: [{
    id: 'cue_drop',
    name: 'Drop',
    kind: 'range',
    timeSec: 42.5,
    durationSec: 8,
    color: '#abcdef',
    tags: ['drop', 'lights'],
    curveId: 'curve_1',
    mappingIds: ['map_1'],
    markerId: 'marker_1',
    enabled: true,
    notes: 'Preserve this cue',
    futureCueField: 'preserved',
  }],
  syncSources: {
    priority: ['stagelinq'],
    futureSyncField: 'preserved',
    sources: {
      mtc: { enabled: true, status: 'online', lockConfidence: 1.5, device: 'MIDI A', futureSourceField: 7 },
      artnet: { enabled: true, port: 6454 },
    },
  },
  assets: {
    futureAssetsField: 'preserved',
    audio: [{ id: 'audio_1', kind: 'audio', path: '/audio.wav', label: 'Song', available: true, futureAssetField: 9 }],
    analysis: [{ id: 'analysis_1', path: '/analysis.json', available: true }],
    stems: [{ id: 'stems_1', path: '/stems', available: false }],
    midi: [{
      id: 'midi_1',
      kind: 'stem_midi_candidates',
      path: '/midi/bass.mid',
      available: true,
      sourceId: 'stem_bass',
      sourceFingerprint: 'stem-sha',
      engine: 'reviewed-engine',
      engineVersion: '1',
      modelSha256: 'C'.repeat(64),
      reviewStatus: 'candidate',
      trusted: false,
    }],
    transcripts: [{
      id: 'transcript_1',
      kind: 'timed_transcript',
      path: '/transcript.json',
      available: true,
      bytes: 512,
      sha256: 'A'.repeat(64),
      sourceFingerprint: 'source-sha',
      parentTrackId: 'track_1',
      sourceGroupId: 'source_group_1',
      rightsStatus: 'verified',
      rightsBasis: 'artist-owned',
      engine: 'faster-whisper',
      engineVersion: 'test',
      modelSha256: 'B'.repeat(64),
      reviewStatus: 'candidate',
      trusted: false,
      correctionApplied: false,
    }],
    lyrics: [{ id: 'lyrics_1', kind: 'edited_lyrics', path: '/lyrics.json', available: true, reviewStatus: 'reviewed' }],
    realtimeStemPreview: { enabled: true, beta: false, status: 'ready', futurePreviewField: true },
  },
  realtime: {
    inputDeviceId: 'coreaudio:default-output',
    inputDeviceName: 'Built-in Output',
    inputDeviceType: 'Native System Audio',
    captureBackend: 'macos_coreaudio_tap',
    inputChannels: 2,
    captureSource: 'system_loopback',
    minSignalDb: -54.5,
    oscIntervalMs: 83,
    pulseNetModelPath: '/models/pulsenet/model_card.json',
    nativeDefaultOsc: false,
    futureRealtimeField: { contractVersion: 2 },
    oscChannels: [{
      id: 'rt_onset_event',
      enabled: true,
      source: 'onsetEvent',
      destId: 'osc_td_main',
      address: '/show/pulsenet/onset',
      gain: 0.75,
      intervalMs: 41,
      futureChannelField: 'preserved',
    }, {
      id: 'rt_drums_event',
      enabled: false,
      source: 'drumsEvent',
      destId: 'osc_resolume',
      address: '/show/pulsenet/drums',
      gain: 1.25,
      intervalMs: 97,
      futureChannelField: { mode: 'edge' },
    }],
  },
};

const serializedFields = contract.serializeContractFields(project);
const reopened = JSON.parse(JSON.stringify({ name: project.name, ...serializedFields }));
const restored = { cues: [], syncSources: {}, assets: {}, realtime: {} };
contract.applyContractFields(restored, reopened);

assert.deepEqual(restored, serializedFields, 'actual UI contract fields survive save/open normalization');
assert.equal(restored.cues[0].futureCueField, 'preserved');
assert.equal(restored.syncSources.futureSyncField, 'preserved');
assert.equal(restored.syncSources.sources.mtc.futureSourceField, 7);
assert.deepEqual(restored.syncSources.priority, contract.SYNC_SOURCE_PRIORITY);
assert.equal(restored.syncSources.sources.mtc.lockConfidence, 1);
assert.equal(restored.assets.audio[0].futureAssetField, 9);
assert.equal(Object.hasOwn(restored.assets.analysis[0], 'sha256'), false);
assert.equal(Object.hasOwn(restored.assets.analysis[0], 'modelSha256'), false);
assert.equal(restored.assets.midi[0].sourceId, 'stem_bass');
assert.equal(restored.assets.midi[0].modelSha256, 'c'.repeat(64));
assert.equal(restored.assets.midi[0].reviewStatus, 'candidate');
assert.equal(restored.assets.midi[0].trusted, false);
assert.equal(restored.assets.transcripts[0].sha256, 'a'.repeat(64));
assert.equal(restored.assets.transcripts[0].modelSha256, 'b'.repeat(64));
assert.equal(restored.assets.transcripts[0].sourceGroupId, 'source_group_1');
assert.equal(restored.assets.transcripts[0].reviewStatus, 'candidate');
assert.equal(restored.assets.transcripts[0].trusted, false);
assert.equal(restored.assets.lyrics[0].reviewStatus, 'reviewed');
assert.equal(restored.assets.realtimeStemPreview.beta, true);
assert.equal(restored.assets.realtimeStemPreview.futurePreviewField, true);
assert.deepEqual(restored.realtime, serializedFields.realtime);
assert.equal(restored.realtime.inputDeviceId, 'coreaudio:default-output');
assert.equal(restored.realtime.inputDeviceName, 'Built-in Output');
assert.equal(restored.realtime.inputDeviceType, 'Native System Audio');
assert.equal(restored.realtime.captureBackend, 'macos_coreaudio_tap');
assert.equal(restored.realtime.captureSource, 'system_loopback');
assert.equal(restored.realtime.minSignalDb, -54.5);
assert.equal(restored.realtime.oscIntervalMs, 83);
assert.equal(restored.realtime.pulseNetModelPath, '/models/pulsenet/model_card.json');
assert.equal(restored.realtime.nativeDefaultOsc, false);
assert.deepEqual(restored.realtime.futureRealtimeField, { contractVersion: 2 });
assert.deepEqual(restored.realtime.oscChannels.map(channel => ({
  source: channel.source,
  address: channel.address,
  gain: channel.gain,
  enabled: channel.enabled,
  intervalMs: channel.intervalMs,
  destId: channel.destId,
})), [{
  source: 'onsetEvent',
  address: '/show/pulsenet/onset',
  gain: 0.75,
  enabled: true,
  intervalMs: 41,
  destId: 'osc_td_main',
}, {
  source: 'drumsEvent',
  address: '/show/pulsenet/drums',
  gain: 1.25,
  enabled: false,
  intervalMs: 97,
  destId: 'osc_resolume',
}]);
assert.equal(restored.realtime.oscChannels[0].futureChannelField, 'preserved');
assert.deepEqual(restored.realtime.oscChannels[1].futureChannelField, { mode: 'edge' });

const safeRealtime = contract.normalizeRealtime({
  inputDeviceId: 77,
  inputDeviceName: 99,
  captureBackend: { unsafe: true },
  inputChannels: 0,
  captureSource: 'unsafe_microphone_alias',
  minSignalDb: -999,
  oscIntervalMs: 2,
  pulseNetModelPath: null,
  nativeDefaultOsc: 'false',
  futureRealtimeField: true,
  oscChannels: [{ source: 'onsetEvent', intervalMs: 9999, futureChannelField: 3 }],
});
assert.equal(safeRealtime.inputDeviceName, '');
assert.equal(safeRealtime.inputDeviceId, '');
assert.equal(safeRealtime.captureBackend, '');
assert.equal(safeRealtime.inputChannels, 1);
assert.equal(safeRealtime.captureSource, 'system_loopback');
assert.equal(safeRealtime.minSignalDb, -96);
assert.equal(safeRealtime.oscIntervalMs, 16);
assert.equal(safeRealtime.pulseNetModelPath, '');
assert.equal(safeRealtime.nativeDefaultOsc, true);
assert.equal(safeRealtime.futureRealtimeField, true);
assert.equal(safeRealtime.oscChannels[0].address, '/strukture/realtime/onset_event');
assert.equal(safeRealtime.oscChannels[0].intervalMs, 2000);
assert.equal(safeRealtime.oscChannels[0].futureChannelField, 3);
assert.equal(contract.normalizeRealtime({ captureSource: 'hardware_input' }).captureSource, 'hardware_input');
assert.equal(contract.normalizeRealtime({ captureSource: 'default_input' }).captureSource, 'default_input');
assert.equal(contract.normalizeRealtime({ endpointId: 'migrated-endpoint' }).inputDeviceId, 'migrated-endpoint',
  'pre-contract endpointId migrates into the persisted inputDeviceId field');
const legacyNamedRealtime = contract.normalizeRealtime({
  inputDeviceName: 'BlackHole 2ch',
  inputDeviceType: 'CoreAudio',
  captureSource: 'system_loopback',
});
assert.equal(legacyNamedRealtime.inputDeviceId, '', 'legacy name/type projects remain loadable until device refresh resolves a stable ID');
assert.equal(legacyNamedRealtime.captureBackend, '', 'legacy projects do not guess a native capture backend');
const defaultRealtime = contract.normalizeRealtime({
  inputChannels: null,
  minSignalDb: null,
  oscIntervalMs: null,
  oscChannels: [{ source: 'drumsEvent', gain: null, intervalMs: null }],
});
assert.equal(defaultRealtime.inputChannels, 2);
assert.equal(defaultRealtime.minSignalDb, -48);
assert.equal(defaultRealtime.oscIntervalMs, 66);
assert.equal(defaultRealtime.oscChannels[0].gain, 1);
assert.equal(defaultRealtime.oscChannels[0].intervalMs, 66);
assert.equal(defaultRealtime.oscChannels[0].address, '/strukture/realtime/drums_event');
assert.equal(defaultRealtime.inputDeviceId, '');
assert.equal(defaultRealtime.captureBackend, '');

const legacyTarget = {
  realtime: {
    ...project.realtime,
    futureRealtimeField: 'must not leak',
  },
};
contract.applyContractFields(legacyTarget, {});
assert.deepEqual(legacyTarget.realtime, contract.normalizeRealtime({}),
  'legacy projects without realtime settings never inherit prior model paths or OSC routes');


console.log('Project contract round-trip passed');
}

main();
