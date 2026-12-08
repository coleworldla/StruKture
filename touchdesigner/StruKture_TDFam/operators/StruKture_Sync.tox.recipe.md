# StruKture Sync `.tox` Recipe

Create this first as a regular TouchDesigner component shell, then register it through TDFam.

## Internal Network

```text
in1_sync_optional
  -> StruKtureSyncCHOP
  -> null_sync_out

StruKtureSyncCHOP
  -> debug DAT / info view
```

## Parameters

Sync page:

- `Use Input`
- `Current BPM`
- `Original BPM`
- `Time Seconds`
- `Time Normalized`
- `Beat Current`
- `Beat In Bar`
- `Bar Current`
- `Phrase Current`
- `Is Downbeat`
- `Reset`

Output page:

- `Show Debug`
- `Fallback BPM`
- `Min Playback Rate`
- `Max Playback Rate`

## Output Contract

The wrapper output should be the raw `StruKtureSyncCHOP` channel set:

- `sync_bpm_current`
- `sync_bpm_original`
- `sync_tempo_ratio`
- `sync_playback_rate`
- `sync_latency_ms`
- `sync_locked`
- `time_seconds`
- `time_normalized`
- `beat_current`
- `beat_in_bar`
- `beat_phase`
- `beat_pulse`
- `beat_is_downbeat`
- `bar_current`
- `bar_phase`
- `bar_pulse`
- `phrase_current`
- `phrase_phase`
- `phrase_pulse`

## Validation

- `126 / 120` outputs `sync_tempo_ratio = 1.05`.
- `Min Playback Rate` / `Max Playback Rate` clamp `sync_playback_rate`.
- Changing `beat_current` emits `beat_pulse = 1` for one cook.
- Changing `bar_current` emits `bar_pulse = 1` for one cook.
- Changing `phrase_current` emits `phrase_pulse = 1` for one cook.
