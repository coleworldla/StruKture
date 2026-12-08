#pragma once
//
// IMPORT A LIVE SET [0.54.0] — one song of an Ableton Live Set rendered from the set's own audio files: every clip that
// plays in the song's stretch, as a list of straight pieces (where in the song, where in its file, at what rate), mixed
// at its gains and written as a stereo WAV. The UI works the pieces out from the set (engine/abletonRender.ts: the
// tempo, the warp markers, the loops, the mute automation); this only reads, resamples, adds and writes.
//
#include <juce_audio_formats/juce_audio_formats.h>
#include <functional>
#include <vector>

namespace strukture::livemix {

/** one straight piece of a clip: song seconds outStart … outEnd play the file from srcStart (seconds) at `rate`
 *  file seconds a song second (1 = as recorded; a warped clip at its own tempo is 1) */
struct Segment { double outStart = 0, outEnd = 0, srcStart = 0, rate = 1; };

struct Source {
    juce::File file;
    /** linear gains into the left and right of the mix (a mono file goes into both) */
    float gainL = 1.0f, gainR = 1.0f;
    std::vector<Segment> segments;
};

struct Plan {
    juce::File out;
    double sampleRate = 44100.0;
    /** the song's length in seconds: the WAV is exactly this long */
    double duration = 0;
    int bits = 24;
    std::vector<Source> sources;
};

struct Result {
    bool ok = false;
    juce::String error;
    /** files the set names that are not there, or that no reader could open */
    juce::StringArray missing;
    int sourcesUsed = 0;
    int segments = 0;
    /** the mix's peak before it was brought down to just under full scale (1 = full scale) */
    double peak = 0;
    /** the gain the whole mix was scaled by so it does not clip (1 = none) */
    double scaled = 1;
    juce::int64 bytes = 0;
};

/** a plan from the UI's JSON: { out, sampleRate, duration, bits, sources: [{ path, gainL, gainR, segments: [[outStart, outEnd, srcStart, rate], …] }] } */
Plan planFromVar(const juce::var& v, juce::String& error);

/** render the plan: read every source's pieces, resample them (cubic), add them, keep the mix under full scale, and
 *  write it (to a .tmp next to `out`, then moved into place). `cancelled` is asked between sources. */
Result render(const Plan& plan, const std::function<bool()>& cancelled = {});

} // namespace strukture::livemix
