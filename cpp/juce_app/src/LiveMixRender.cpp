#include "LiveMixRender.h"
#include "AudioFormatSupport.h"
#include <cmath>
#include <map>

namespace strukture::livemix {
using namespace juce;

namespace {
double num(const var& v, double fallback) {
    if (v.isDouble() || v.isInt() || v.isInt64()) { const double d = static_cast<double>(v); return std::isfinite(d) ? d : fallback; }
    return fallback;
}

/** Catmull-Rom between y1 and y2 at t (0…1): smooth enough for a reference mix, exact at whole samples */
inline float cubic(float y0, float y1, float y2, float y3, float t) {
    const float a = -0.5f * y0 + 1.5f * y1 - 1.5f * y2 + 0.5f * y3;
    const float b = y0 - 2.5f * y1 + 2.0f * y2 - 0.5f * y3;
    const float c = -0.5f * y0 + 0.5f * y2;
    return ((a * t + b) * t + c) * t + y1;
}
} // namespace

Plan planFromVar(const var& v, String& error) {
    Plan p;
    const String out = v.getProperty("out", "").toString().trim();
    if (out.isEmpty() || ! File::isAbsolutePath(out)) { error = "out must be an absolute path"; return p; }
    p.out = File(out);
    p.sampleRate = jlimit(8000.0, 192000.0, num(v.getProperty("sampleRate", 44100.0), 44100.0));
    p.duration = num(v.getProperty("duration", 0.0), 0.0);
    if (! (p.duration > 0.0) || p.duration > 4.0 * 3600.0) { error = "duration must be between 0 and 4 hours"; return p; }
    p.bits = static_cast<int>(num(v.getProperty("bits", 24), 24)) == 16 ? 16 : 24;
    if (const auto* list = v.getProperty("sources", var()).getArray()) {
        for (const auto& s : *list) {
            Source src;
            const String path = s.getProperty("path", "").toString().trim();
            if (path.isEmpty() || ! File::isAbsolutePath(path)) continue;
            src.file = File(path);
            src.gainL = static_cast<float>(num(s.getProperty("gainL", 1.0), 1.0));
            src.gainR = static_cast<float>(num(s.getProperty("gainR", 1.0), 1.0));
            if (const auto* segs = s.getProperty("segments", var()).getArray()) {
                for (const auto& g : *segs) {
                    const auto* a = g.getArray();
                    if (a == nullptr || a->size() < 4) continue;
                    Segment seg { num((*a)[0], 0), num((*a)[1], 0), num((*a)[2], 0), num((*a)[3], 1) };
                    if (seg.outEnd > seg.outStart && seg.rate > 0.0 && seg.rate < 16.0) src.segments.push_back(seg);
                }
            }
            if (! src.segments.empty()) p.sources.push_back(std::move(src));
        }
    }
    return p;
}

Result render(const Plan& plan, const std::function<bool()>& cancelled) {
    Result r;
    const double sr = plan.sampleRate;
    const int64 total = static_cast<int64>(std::llround(plan.duration * sr));
    if (total <= 0 || total > static_cast<int64>(std::numeric_limits<int>::max())) { r.error = "the song's length is out of range"; return r; }
    const int n = static_cast<int>(total);
    AudioBuffer<float> mix(2, n);
    mix.clear();
    AudioFormatManager formats;
    strukture::audio::registerSupportedAudioFormats(formats);
    // one reader a file: a stem plays in many clips
    std::map<String, std::unique_ptr<AudioFormatReader>> readers;
    const int chunk = 1 << 15;
    AudioBuffer<float> block;
    for (const auto& src : plan.sources) {
        if (cancelled && cancelled()) { r.error = "cancelled"; return r; }
        const String key = src.file.getFullPathName();
        auto it = readers.find(key);
        if (it == readers.end()) {
            std::unique_ptr<AudioFormatReader> reader;
            if (src.file.existsAsFile()) reader = strukture::audio::createReaderFor(formats, src.file);
            it = readers.emplace(key, std::move(reader)).first;
        }
        AudioFormatReader* reader = it->second.get();
        if (reader == nullptr || reader->lengthInSamples <= 0 || reader->numChannels < 1) { r.missing.addIfNotAlreadyThere(key); continue; }
        const int chans = jmin(2, static_cast<int>(reader->numChannels));
        const double fileRate = reader->sampleRate > 0 ? reader->sampleRate : sr;
        bool used = false;
        // a clip starts and stops with a short fade, as Live's default clip fades do (no click at a hard cut); the
        // pieces a clip is cut into at tempo changes and warp markers follow on from each other with none
        const int64 fade = std::max<int64>(1, std::llround(0.004 * sr));
        for (size_t si = 0; si < src.segments.size(); ++si) {
            if (cancelled && cancelled()) { r.error = "cancelled"; return r; }
            const auto& seg = src.segments[si];
            int64 o0 = std::llround(seg.outStart * sr), o1 = std::llround(seg.outEnd * sr);
            o0 = jlimit<int64>(0, total, o0); o1 = jlimit<int64>(0, total, o1);
            if (o1 <= o0) continue;
            const bool fadeIn = si == 0 || std::abs(src.segments[si - 1].outEnd - seg.outStart) > 1e-6;
            const bool fadeOut = si + 1 == src.segments.size() || std::abs(src.segments[si + 1].outStart - seg.outEnd) > 1e-6;
            const int64 f = std::min<int64>(fade, (o1 - o0) / 2);
            // file samples a song sample, and where the piece's first song sample reads the file
            const double step = seg.rate * fileRate / sr;
            const double first = seg.srcStart * fileRate + (static_cast<double>(o0) - seg.outStart * sr) * step;
            for (int64 o = o0; o < o1; o += chunk) {
                const int count = static_cast<int>(jmin<int64>(chunk, o1 - o));
                const double p0 = first + static_cast<double>(o - o0) * step;
                const int64 b0 = static_cast<int64>(std::floor(p0)) - 1;
                const int len = static_cast<int>(std::ceil(static_cast<double>(count) * step)) + 4;
                block.setSize(chans, len, false, false, true);
                block.clear();
                // (read() gives silence for samples outside the file: before its start, past its end)
                reader->read(&block, 0, len, b0, true, chans > 1);
                for (int k = 0; k < count; ++k) {
                    const double pos = p0 + static_cast<double>(k) * step - static_cast<double>(b0);
                    const int i = static_cast<int>(std::floor(pos));
                    if (i < 1 || i + 2 >= len) continue;
                    const float t = static_cast<float>(pos - i);
                    const float* l = block.getReadPointer(0);
                    const float* rr = block.getReadPointer(chans > 1 ? 1 : 0);
                    const float vl = cubic(l[i - 1], l[i], l[i + 1], l[i + 2], t);
                    const float vr = chans > 1 ? cubic(rr[i - 1], rr[i], rr[i + 1], rr[i + 2], t) : vl;
                    const int at = static_cast<int>(o) + k;
                    float g = 1.0f;
                    if (f > 0 && fadeIn && at - o0 < f) g = static_cast<float>(at - o0) / static_cast<float>(f);
                    if (f > 0 && fadeOut && o1 - at <= f) g = std::min(g, static_cast<float>(o1 - at - 1) / static_cast<float>(f));
                    mix.addSample(0, at, vl * src.gainL * g);
                    mix.addSample(1, at, vr * src.gainR * g);
                }
            }
            ++r.segments;
            used = true;
        }
        if (used) ++r.sourcesUsed;
    }
    // a sum of many stems can pass full scale: the whole mix is brought down to just under it (one gain, no limiter)
    r.peak = jmax(mix.getMagnitude(0, 0, n), mix.getMagnitude(1, 0, n));
    if (r.peak > 0.98) { r.scaled = 0.98 / r.peak; mix.applyGain(static_cast<float>(r.scaled)); }
    const File tmp = plan.out.getSiblingFile(plan.out.getFileName() + ".tmp");
    tmp.deleteFile();
    if (! plan.out.getParentDirectory().createDirectory()) { r.error = "cannot make the folder " + plan.out.getParentDirectory().getFullPathName(); return r; }
    {
        std::unique_ptr<FileOutputStream> stream(tmp.createOutputStream());
        if (stream == nullptr || ! stream->openedOk()) { r.error = "cannot write " + tmp.getFullPathName(); return r; }
        WavAudioFormat wav;
        std::unique_ptr<AudioFormatWriter> writer(wav.createWriterFor(stream.get(), sr, 2, plan.bits, {}, 0));
        if (writer == nullptr) { r.error = "cannot create a WAV writer"; return r; }
        stream.release(); // the writer owns it now
        if (! writer->writeFromAudioSampleBuffer(mix, 0, n)) { r.error = "write failed"; writer.reset(); tmp.deleteFile(); return r; }
        writer->flush();
    }
    plan.out.deleteFile();
    if (! tmp.moveFileTo(plan.out)) { tmp.deleteFile(); r.error = "cannot move the render into place"; return r; }
    r.bytes = plan.out.getSize();
    r.ok = true;
    return r;
}

} // namespace strukture::livemix
