(function installStruKtureProjectContract(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.StruKtureProjectContract = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createProjectContractApi() {
  'use strict';

  const SYNC_SOURCE_PRIORITY = Object.freeze(['ltc', 'mtc', 'artnet', 'prodjlink', 'stagelinq']);

  function finiteNumber(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function clamp01(value) {
    return Math.max(0, Math.min(1, finiteNumber(value, 0)));
  }

  function clamp(value, minimum, maximum, fallback) {
    const normalized = value == null || value === '' ? fallback : finiteNumber(value, fallback);
    return Math.max(minimum, Math.min(maximum, normalized));
  }

  function normalizeCue(cue = {}, index = 0) {
    const source = cue && typeof cue === 'object' ? cue : {};
    const kind = source.kind === 'range' ? 'range' : 'point';
    const rawDuration = source.durationSec == null ? null : Number(source.durationSec);
    return {
      ...source,
      id: String(source.id || ('cue_' + (index + 1))).trim() || ('cue_' + (index + 1)),
      name: String(source.name || source.label || ('Cue ' + (index + 1))),
      kind,
      timeSec: Math.max(0, finiteNumber(source.timeSec, 0)),
      durationSec: kind === 'range' && Number.isFinite(rawDuration) ? Math.max(0, rawDuration) : null,
      color: String(source.color || '#4ec9e8'),
      tags: Array.isArray(source.tags) ? source.tags.map(String) : [],
      curveId: source.curveId || null,
      mappingIds: Array.isArray(source.mappingIds) ? source.mappingIds.map(String) : [],
      markerId: source.markerId || null,
      enabled: source.enabled !== false,
      notes: String(source.notes || ''),
    };
  }

  function normalizeCues(cues) {
    return (Array.isArray(cues) ? cues : [])
      .map(normalizeCue)
      .sort((a, b) => a.timeSec - b.timeSec);
  }

  function normalizeSyncSource(source = {}, key = 'ltc') {
    const value = source && typeof source === 'object' ? source : {};
    const betaDefault = key === 'prodjlink' || key === 'stagelinq';
    return {
      ...value,
      enabled: value.enabled === true,
      status: String(value.status || (betaDefault ? 'beta' : 'idle')),
      lockConfidence: clamp01(value.lockConfidence),
      lastError: String(value.lastError || ''),
      device: String(value.device || ''),
      port: value.port == null || !Number.isFinite(Number(value.port)) ? null : Number(value.port),
    };
  }

  function normalizeSyncSources(syncSources = {}) {
    const value = syncSources && typeof syncSources === 'object' ? syncSources : {};
    const sourceMap = value.sources && typeof value.sources === 'object' ? value.sources : {};
    const sources = {};
    SYNC_SOURCE_PRIORITY.forEach(key => {
      sources[key] = normalizeSyncSource(sourceMap[key], key);
    });
    return {
      ...value,
      priority: SYNC_SOURCE_PRIORITY.slice(),
      sources,
    };
  }

  function normalizeAssetRef(asset = {}, index = 0, fallbackKind = 'asset') {
    const value = asset && typeof asset === 'object' ? asset : {};
    const normalized = {
      ...value,
      id: String(value.id || (fallbackKind + '_' + (index + 1))).trim() || (fallbackKind + '_' + (index + 1)),
      kind: String(value.kind || fallbackKind),
      path: String(value.path || ''),
      label: String(value.label || value.name || ''),
      available: value.available === true,
      sourceId: value.sourceId || null,
      createdAt: String(value.createdAt || ''),
      bytes: Math.max(0, finiteNumber(value.bytes, 0)),
      sha256: String(value.sha256 || '').toLowerCase(),
      sourceFingerprint: String(value.sourceFingerprint || ''),
      parentTrackId: value.parentTrackId || null,
      sourceGroupId: value.sourceGroupId || null,
      rightsStatus: ['unknown', 'pending', 'verified', 'restricted', 'blocked'].includes(value.rightsStatus)
        ? value.rightsStatus
        : 'unknown',
      rightsBasis: String(value.rightsBasis || ''),
      verifiedAt: String(value.verifiedAt || ''),
      engine: String(value.engine || ''),
      engineVersion: String(value.engineVersion || ''),
      modelSha256: String(value.modelSha256 || '').toLowerCase(),
      reviewStatus: ['candidate', 'reviewed', 'approved', 'rejected', 'quarantined'].includes(value.reviewStatus)
        ? value.reviewStatus
        : 'candidate',
      trusted: value.trusted === true,
      correctionApplied: value.correctionApplied === true,
    };
    if (!/^[0-9a-f]{64}$/.test(normalized.sha256)) delete normalized.sha256;
    if (!/^[0-9a-f]{64}$/.test(normalized.modelSha256)) delete normalized.modelSha256;
    return normalized;
  }

  function normalizeAssets(assets = {}) {
    const value = assets && typeof assets === 'object' ? assets : {};
    const preview = value.realtimeStemPreview && typeof value.realtimeStemPreview === 'object'
      ? value.realtimeStemPreview
      : {};
    return {
      ...value,
      audio: (Array.isArray(value.audio) ? value.audio : []).map((asset, index) => normalizeAssetRef(asset, index, 'audio')),
      analysis: (Array.isArray(value.analysis) ? value.analysis : []).map((asset, index) => normalizeAssetRef(asset, index, 'analysis')),
      stems: (Array.isArray(value.stems) ? value.stems : []).map((asset, index) => normalizeAssetRef(asset, index, 'stems')),
      midi: (Array.isArray(value.midi) ? value.midi : []).map((asset, index) => normalizeAssetRef(asset, index, 'midi')),
      transcripts: (Array.isArray(value.transcripts) ? value.transcripts : []).map((asset, index) => normalizeAssetRef(asset, index, 'transcript')),
      lyrics: (Array.isArray(value.lyrics) ? value.lyrics : []).map((asset, index) => normalizeAssetRef(asset, index, 'lyrics')),
      realtimeStemPreview: {
        ...preview,
        enabled: preview.enabled === true,
        beta: true,
        status: String(preview.status || 'disabled'),
        lastError: String(preview.lastError || ''),
      },
    };
  }

  function defaultRealtimeOscAddress(source) {
    if (source === 'onsetEvent') return '/strukture/realtime/onset_event';
    if (source === 'drumsEvent') return '/strukture/realtime/drums_event';
    return '/strukture/realtime/' + source.replace(/Likelihood$/, '').toLowerCase();
  }

  function normalizeRealtimeOscChannel(channel = {}, index = 0, defaultIntervalMs = 66) {
    const value = channel && typeof channel === 'object' ? channel : {};
    const source = typeof value.source === 'string' && value.source.trim()
      ? value.source.trim()
      : 'energy';
    const fallbackId = 'rt_channel_' + (index + 1);
    return {
      ...value,
      id: typeof value.id === 'string' && value.id.trim() ? value.id : fallbackId,
      enabled: value.enabled !== false,
      source,
      destId: typeof value.destId === 'string' ? value.destId : '',
      address: typeof value.address === 'string' && value.address.trim()
        ? value.address
        : defaultRealtimeOscAddress(source),
      gain: value.gain == null || value.gain === '' ? 1 : finiteNumber(value.gain, 1),
      intervalMs: Math.round(clamp(value.intervalMs, 16, 2000, defaultIntervalMs)),
    };
  }

  function normalizeRealtime(realtime = {}) {
    const value = realtime && typeof realtime === 'object' ? realtime : {};
    const oscIntervalMs = Math.round(clamp(value.oscIntervalMs, 16, 2000, 66));
    const captureSource = value.captureSource === 'hardware_input' || value.captureSource === 'default_input'
      ? value.captureSource
      : 'system_loopback';
    return {
      ...value,
      inputDeviceId: typeof value.inputDeviceId === 'string'
        ? value.inputDeviceId
        : (typeof value.endpointId === 'string' ? value.endpointId : ''),
      inputDeviceName: typeof value.inputDeviceName === 'string' ? value.inputDeviceName : '',
      inputDeviceType: typeof value.inputDeviceType === 'string' ? value.inputDeviceType : '',
      captureBackend: typeof value.captureBackend === 'string' ? value.captureBackend : '',
      inputChannels: Math.round(clamp(value.inputChannels, 1, 32, 2)),
      captureSource,
      minSignalDb: clamp(value.minSignalDb, -96, 0, -48),
      oscIntervalMs,
      pulseNetModelPath: typeof value.pulseNetModelPath === 'string' ? value.pulseNetModelPath : '',
      nativeDefaultOsc: typeof value.nativeDefaultOsc === 'boolean' ? value.nativeDefaultOsc : true,
      oscChannels: (Array.isArray(value.oscChannels) ? value.oscChannels : [])
        .map((channel, index) => normalizeRealtimeOscChannel(channel, index, oscIntervalMs)),
    };
  }

  function serializeContractFields(project = {}) {
    return {
      cues: normalizeCues(project.cues),
      syncSources: normalizeSyncSources(project.syncSources),
      assets: normalizeAssets(project.assets),
      realtime: normalizeRealtime(project.realtime),
    };
  }

  function applyContractFields(project, data = {}) {
    if (!project || typeof project !== 'object') throw new TypeError('project must be an object');
    if (Object.prototype.hasOwnProperty.call(data, 'cues')) project.cues = normalizeCues(data.cues);
    else project.cues = normalizeCues(project.cues);
    if (Object.prototype.hasOwnProperty.call(data, 'syncSources')) project.syncSources = normalizeSyncSources(data.syncSources);
    else project.syncSources = normalizeSyncSources(project.syncSources);
    if (Object.prototype.hasOwnProperty.call(data, 'assets')) project.assets = normalizeAssets(data.assets);
    else project.assets = normalizeAssets(project.assets);
    // Realtime model paths and OSC routes are project-scoped outputs. A
    // legacy project with no realtime field must start from safe defaults,
    // never inherit live routes from the project that happened to precede it.
    if (Object.prototype.hasOwnProperty.call(data, 'realtime')) project.realtime = normalizeRealtime(data.realtime);
    else project.realtime = normalizeRealtime({});
    return project;
  }

  return Object.freeze({
    SYNC_SOURCE_PRIORITY,
    normalizeCue,
    normalizeCues,
    normalizeSyncSource,
    normalizeSyncSources,
    normalizeAssetRef,
    normalizeAssets,
    normalizeRealtimeOscChannel,
    normalizeRealtime,
    serializeContractFields,
    applyContractFields,
  });
});
