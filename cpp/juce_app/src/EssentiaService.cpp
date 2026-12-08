// SPDX-License-Identifier: AGPL-3.0-or-later
#include "EssentiaService.h"

#include "AudioFormatSupport.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>

using namespace juce;

namespace strukture::ess
{

namespace
{
double nowMs() { return Time::getMillisecondCounterHiRes(); }

var numbers(const float* v, size_t n)
{
    Array<var> a;
    a.ensureStorageAllocated(static_cast<int>(n));
    for (size_t i = 0; i < n; ++i)
        a.add(std::isfinite(v[i]) ? static_cast<double>(v[i]) : 0.0);
    return a;
}

var obj(std::initializer_list<std::pair<const char*, var>> props)
{
    auto* o = new DynamicObject();
    for (const auto& [k, v] : props)
        o->setProperty(k, v);
    return var(o);
}

const char* const kOnsetMethods[] = { "hfc", "complex", "flux", "melflux", "rms" };
const char* const kKeyProfiles[] = { "bgate", "edma", "edmm", "braw", "temperley", "krumhansl", "shaath", "diatonic", "noland", "gomez" };

template <size_t N>
bool oneOf(const String& s, const char* const (&list)[N])
{
    for (const char* x : list)
        if (s == x) return true;
    return false;
}

void appendNumber(std::string& s, double v)
{
    if (! std::isfinite(v)) v = 0.0;
    char b[32];
    std::snprintf(b, sizeof b, "%.5g", v);
    s += b;
}
} // namespace

EssentiaService::EssentiaService(NativeRealtimeAudioAnalyzer& c) : capture(c), ring(static_cast<size_t>(kRing), 0.0f) {}

EssentiaService::~EssentiaService()
{
    stopLive();
    std::lock_guard<std::mutex> lock(jobsLock);
    for (auto& [id, job] : jobs)
        job->cancel = true;
    for (auto& [id, job] : jobs)
        if (job->thread.joinable())
            job->thread.join();
}

// ---- settings and values as the bridge sends them

Settings EssentiaService::settingsFrom(const var& v, Settings s)
{
    if (! v.isObject())
        return s;
    if (v.hasProperty("onsetMethod") && oneOf(v["onsetMethod"].toString(), kOnsetMethods))
        s.onsetMethod = v["onsetMethod"].toString().toStdString();
    if (v.hasProperty("onsetSensitivity"))
        s.onsetSensitivity = std::clamp(static_cast<float>(static_cast<double>(v["onsetSensitivity"])), 0.0f, 1.0f);
    if (v.hasProperty("bpmMin"))
        s.bpmMin = std::clamp(static_cast<int>(v["bpmMin"]), 40, 180);
    if (v.hasProperty("bpmMax"))
        s.bpmMax = std::clamp(static_cast<int>(v["bpmMax"]), 60, 250);
    if (s.bpmMax - s.bpmMin < 20)
        s.bpmMax = std::min(250, s.bpmMin + 20);
    if (v.hasProperty("keyProfile") && oneOf(v["keyProfile"].toString(), kKeyProfiles))
        s.keyProfile = v["keyProfile"].toString().toStdString();
    if (v.hasProperty("keySeconds"))
        s.keySeconds = std::clamp(static_cast<float>(static_cast<double>(v["keySeconds"])), 2.0f, 60.0f);
    return s;
}

var EssentiaService::settingsVar(const Settings& s)
{
    return obj({ { "onsetMethod", String(s.onsetMethod) }, { "onsetSensitivity", static_cast<double>(s.onsetSensitivity) },
                 { "bpmMin", s.bpmMin }, { "bpmMax", s.bpmMax }, { "keyProfile", String(s.keyProfile) },
                 { "keySeconds", static_cast<double>(s.keySeconds) } });
}

var EssentiaService::frameVar(const Frame& f)
{
    return obj({
        { "t", f.t },
        { "centroid", f.centroid }, { "rolloff", f.rolloff }, { "flux", f.flux }, { "hfc", f.hfc },
        { "complexity", f.complexity }, { "flatness", f.flatness },
        { "mfcc", numbers(f.mfcc.data(), f.mfcc.size()) }, { "mel", numbers(f.mel.data(), f.mel.size()) },
        { "contrast", numbers(f.contrast.data(), f.contrast.size()) },
        { "pitch", f.pitch }, { "pitchConfidence", f.pitchConfidence }, { "note", f.note },
        { "chroma", numbers(f.chroma.data(), f.chroma.size()) },
        { "key", f.key }, { "scale", f.scale }, { "keyStrength", f.keyStrength },
        { "dissonance", f.dissonance }, { "inharmonicity", f.inharmonicity },
        { "onsetStrength", f.onsetStrength }, { "bpm", f.bpm }, { "beatPhase", f.beatPhase }, { "beatConfidence", f.beatConfidence },
        { "rms", f.rms }, { "zcr", f.zcr }, { "momentary", f.momentary }, { "shortTerm", f.shortTerm },
        { "integrated", f.integrated }, { "range", f.range },
        { "spectrum", numbers(f.spectrum.data(), f.spectrum.size()) },
    });
}

// ---- LIVE

void EssentiaService::captured(const float* const* channels, int numChannels, int numSamples, double rate) noexcept
{
    if (! tapOn.load(std::memory_order_acquire) || channels == nullptr || numSamples <= 0)
        return;
    if (rate > 1000.0 && std::abs(rate - tapRate.load(std::memory_order_relaxed)) > 0.5)
    {
        tapRate.store(rate, std::memory_order_relaxed);
        rateChanges.fetch_add(1, std::memory_order_release);
    }
    const uint64_t w = writePos.load(std::memory_order_relaxed);
    const uint64_t r = readPos.load(std::memory_order_acquire);
    const uint64_t room = kRing - (w - r);
    const int count = static_cast<int>(std::min<uint64_t>(room, static_cast<uint64_t>(numSamples)));
    if (count < numSamples)
        droppedSamples.fetch_add(static_cast<uint64_t>(numSamples - count), std::memory_order_relaxed);
    const int nch = std::max(0, numChannels);
    for (int i = 0; i < count; ++i)
    {
        double sum = 0.0;
        int used = 0;
        for (int ch = 0; ch < nch; ++ch)
        {
            if (channels[ch] == nullptr) continue;
            const float v = channels[ch][i];
            sum += std::isfinite(v) ? static_cast<double>(v) : 0.0;
            ++used;
        }
        ring[static_cast<size_t>((w + static_cast<uint64_t>(i)) & (kRing - 1))] = used > 0 ? static_cast<float>(sum / used) : 0.0f;
    }
    writePos.store(w + static_cast<uint64_t>(count), std::memory_order_release);
}

var EssentiaService::live(const var& options)
{
    lastPollMs.store(nowMs());
    String error;
    if (options.hasProperty("settings"))
    {
        std::lock_guard<std::mutex> lock(settingsLock);
        settings = settingsFrom(options["settings"], settings);
        settingsChanges.fetch_add(1);
    }
    if (options.hasProperty("enable"))
    {
        if (static_cast<bool>(options["enable"]))
        {
            const auto r = startLive();
            if (! static_cast<bool>(r["ok"]))
                error = r["error"].toString();
        }
        else
        {
            stopLive();
        }
    }

    auto* o = new DynamicObject();
    var reply(o);
    o->setProperty("ok", error.isEmpty());
    o->setProperty("available", available());
    o->setProperty("version", String(version()));
    o->setProperty("enabled", workerRunning.load());
    {
        std::lock_guard<std::mutex> lock(published);
        o->setProperty("hearing", workerRunning.load() && lastAudioMs > 0 && nowMs() - lastAudioMs < 1000.0);
        o->setProperty("sampleRate", sampleRate);
        o->setProperty("frameRate", frameRate);
        o->setProperty("frameSize", frameSize);
        o->setProperty("hopSize", hopSize);
        o->setProperty("generation", static_cast<int64>(generation));
        o->setProperty("frames", static_cast<int64>(frames));
        o->setProperty("onsets", static_cast<int64>(onsets));
        o->setProperty("beats", static_cast<int64>(beats));
        o->setProperty("cpu", cpu);
        o->setProperty("warning", String(warning));
        if (haveFrame)
            o->setProperty("frame", frameVar(latest));
    }
    o->setProperty("dropped", static_cast<int64>(droppedSamples.load()));
    {
        std::lock_guard<std::mutex> lock(settingsLock);
        o->setProperty("settings", settingsVar(settings));
    }
    o->setProperty("error", error.isNotEmpty() ? error : (available() ? String() : String(initError())));
    return reply;
}

var EssentiaService::startLive()
{
    if (! available())
        return obj({ { "ok", false }, { "error", String(initError()) } });
    const auto err = initError();
    if (! err.empty())
        return obj({ { "ok", false }, { "error", String(err) } });
    std::lock_guard<std::mutex> lock(lifecycle);
    if (workerRunning.load())
        return obj({ { "ok", true } });
    if (worker.joinable())
        worker.join();   // an earlier worker that stopped itself
    // the ring restarts empty: no callback writes while the tap is off
    tapOn.store(false);
    capture.setCaptureTap(nullptr);
    writePos.store(0);
    readPos.store(0);
    droppedSamples.store(0);
    {
        std::lock_guard<std::mutex> p(published);
        haveFrame = false;
        frames = onsets = beats = 0;
        lastAudioMs = 0;
    }
    stopWorker.store(false);
    workerRunning.store(true);
    lastPollMs.store(nowMs());
    worker = std::thread([this] { workerLoop(); });
    tapOn.store(true, std::memory_order_release);
    capture.setCaptureTap(this);
    return obj({ { "ok", true } });
}

void EssentiaService::stopLive()
{
    std::lock_guard<std::mutex> lock(lifecycle);
    tapOn.store(false, std::memory_order_release);
    capture.setCaptureTap(nullptr);
    stopWorker.store(true);
    if (worker.joinable())
        worker.join();
    workerRunning.store(false);
}

void EssentiaService::workerLoop()
{
    std::unique_ptr<Analyzer> analyzer;
    uint64_t seenRateChanges = ~uint64_t { 0 }, seenSettings = ~uint64_t { 0 };
    std::vector<float> chunk(8192);
    double cpuEma = 0.0;
    while (! stopWorker.load())
    {
        std::this_thread::sleep_for(std::chrono::milliseconds(4));
        if (nowMs() - lastPollMs.load() > idleTimeoutMs.load())
        {
            // nobody is asking: stop listening (the UI was closed or reloaded)
            tapOn.store(false, std::memory_order_release);
            capture.setCaptureTap(nullptr);
            break;
        }
        const double rate = tapRate.load(std::memory_order_relaxed);
        const uint64_t changes = rateChanges.load(std::memory_order_acquire);
        const uint64_t settingsNow = settingsChanges.load();
        if (rate > 1000.0 && (! analyzer || changes != seenRateChanges || settingsNow != seenSettings))
        {
            Settings s;
            {
                std::lock_guard<std::mutex> lock(settingsLock);
                s = settings;
            }
            analyzer = std::make_unique<Analyzer>(rate, s);
            seenRateChanges = changes;
            seenSettings = settingsNow;
            std::lock_guard<std::mutex> lock(published);
            ++generation;
            sampleRate = rate;
            frameRate = analyzer->frameRate();
            frameSize = analyzer->frameSize();
            hopSize = analyzer->hopSize();
            warning = analyzer->warning();
        }
        const uint64_t w = writePos.load(std::memory_order_acquire);
        uint64_t r = readPos.load(std::memory_order_relaxed);
        if (w == r || ! analyzer)
        {
            readPos.store(w, std::memory_order_release);
            continue;
        }
        Frame last;
        bool got = false;
        uint64_t newFrames = 0, newOnsets = 0, newBeats = 0;
        const auto t0 = std::chrono::steady_clock::now();
        const uint64_t total = w - r;
        while (r < w)
        {
            const size_t n = static_cast<size_t>(std::min<uint64_t>(w - r, chunk.size()));
            for (size_t i = 0; i < n; ++i)
                chunk[i] = ring[static_cast<size_t>((r + i) & (kRing - 1))];
            r += n;
            readPos.store(r, std::memory_order_release);
            analyzer->push(chunk.data(), static_cast<int>(n), [&](const Frame& f) {
                last = f;
                got = true;
                ++newFrames;
                newOnsets += f.onset ? 1 : 0;
                newBeats += f.beat ? 1 : 0;
            });
        }
        const double spent = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
        const double audio = static_cast<double>(total) / rate;
        if (audio > 0)
            cpuEma = cpuEma * 0.95 + (spent / audio) * 0.05;
        std::lock_guard<std::mutex> lock(published);
        lastAudioMs = nowMs();
        cpu = cpuEma;
        if (got)
        {
            latest = last;
            // an onset or beat in an earlier frame of this batch still shows as this frame's
            latest.onset = newOnsets > 0;
            latest.beat = newBeats > 0;
            haveFrame = true;
        }
        frames += newFrames;
        onsets += newOnsets;
        beats += newBeats;
    }
    workerRunning.store(false);
}

// ---- SONG

bool EssentiaService::decode(const File& file, std::vector<std::vector<float>>& channels, double& rate, String& error,
                             const String& channel)
{
    AudioFormatManager formats;
    strukture::audio::registerSupportedAudioFormats(formats);
    auto reader = strukture::audio::createReaderFor(formats, file);
    if (reader == nullptr)
    {
        error = "could not open " + file.getFullPathName();
        return false;
    }
    rate = reader->sampleRate;
    const auto length = reader->lengthInSamples;
    if (rate <= 0 || length <= 0)
    {
        error = "the file has no audio";
        return false;
    }
    if (static_cast<double>(length) / rate > 20.0 * 60.0)
    {
        error = "longer than 20 minutes";
        return false;
    }
    const int fileChannels = static_cast<int>(std::clamp<unsigned int>(reader->numChannels, 1u, 2u));
    // a song with timecode on one side: only its music side, as one channel
    const int only = (channel == "left" || channel == "right") && fileChannels == 2 ? (channel == "left" ? 0 : 1) : -1;
    const int nch = only >= 0 ? 1 : fileChannels;
    channels.assign(static_cast<size_t>(nch), std::vector<float>(static_cast<size_t>(length)));
    // read in blocks straight into place: the song is held once, not twice
    constexpr int kBlock = 1 << 16;
    AudioBuffer<float> block(fileChannels, kBlock);
    for (int64 at = 0; at < length; at += kBlock)
    {
        const int n = static_cast<int>(std::min<int64>(kBlock, length - at));
        if (! reader->read(&block, 0, n, at, true, fileChannels > 1))
        {
            error = "could not read " + file.getFileName();
            return false;
        }
        for (int c = 0; c < nch; ++c)
        {
            const float* src = block.getReadPointer(only >= 0 ? only : c);
            std::copy(src, src + n, channels[static_cast<size_t>(c)].begin() + static_cast<std::ptrdiff_t>(at));
        }
    }
    return true;
}

String EssentiaService::songJson(const SongResult& r, const Settings& s, const String& path, const String& tag, const String& channel)
{
    Array<var> beatList, onsetList;
    for (const float b : r.beats) beatList.add(std::round(b * 10000.0) / 10000.0);
    for (const float o : r.onsets) onsetList.add(std::round(o * 10000.0) / 10000.0);
    const var meta = obj({
        { "format", "strukture-essentia" },
        { "version", 1 },
        { "essentia", String(version()) },
        { "tag", tag },
        { "settings", settingsVar(s) },
        { "source", obj({ { "path", path }, { "channel", channel.isEmpty() ? String("stereo") : channel }, { "sampleRate", r.sampleRate }, { "duration", r.duration } }) },
        { "bpm", r.bpm }, { "bpmConfidence", r.bpmConfidence },
        { "beats", beatList }, { "onsets", onsetList },
        { "key", String(noteName(r.key)) }, { "scale", r.scale == 0 ? "major" : r.scale == 1 ? "minor" : "" }, { "keyStrength", r.keyStrength },
        { "loudness", obj({ { "integrated", r.integrated }, { "range", r.loudnessRange }, { "peak", r.peak } }) },
        { "warning", String(r.warning) },
    });
    // the curves by hand: five significant digits each keeps a song's file near a megabyte
    std::string curves = ",\"curves\":{\"fps\":";
    appendNumber(curves, r.curves.fps);
    curves += ",\"names\":[";
    for (size_t i = 0; i < r.curves.names.size(); ++i)
        curves += (i ? ",\"" : "\"") + r.curves.names[i] + "\"";
    curves += "],\"values\":[";
    for (size_t c = 0; c < r.curves.values.size(); ++c)
    {
        curves += c ? ",[" : "[";
        const auto& v = r.curves.values[c];
        for (size_t i = 0; i < v.size(); ++i)
        {
            if (i) curves += ",";
            appendNumber(curves, v[i]);
        }
        curves += "]";
    }
    curves += "]}}";
    auto json = JSON::toString(meta, true);
    json = json.trimEnd().dropLastCharacters(1) + String(curves);   // the meta object's closing brace, then the curves
    return json;
}

var EssentiaService::songStart(const var& options)
{
    if (! available())
        return obj({ { "ok", false }, { "error", String(initError()) } });
    const File in(options["path"].toString());
    const File out(options["out"].toString());
    if (options["path"].toString().isEmpty() || ! File::isAbsolutePath(options["path"].toString()) || ! in.existsAsFile())
        return obj({ { "ok", false }, { "error", "no audio file at " + options["path"].toString() } });
    if (options["out"].toString().isEmpty() || ! File::isAbsolutePath(options["out"].toString()) || ! out.getFileName().endsWithIgnoreCase(".json"))
        return obj({ { "ok", false }, { "error", "out must be an absolute .json path" } });
    const Settings s = settingsFrom(options["settings"]);
    const String tag = options["tag"].toString();
    const String channel = options["channel"].toString();

    std::lock_guard<std::mutex> lock(jobsLock);
    // finished jobs go once a newer one starts
    for (auto it = jobs.begin(); it != jobs.end();)
    {
        if (it->second->state.load() != 0)
        {
            if (it->second->thread.joinable()) it->second->thread.join();
            it = jobs.erase(it);
        }
        else ++it;
    }
    auto job = std::make_unique<SongJob>();
    job->id = "ess-" + String(++jobCounter);
    auto* j = job.get();
    j->thread = std::thread([j, in, out, s, tag, channel] {
        std::vector<std::vector<float>> channels;
        double rate = 0;
        String error;
        if (! decode(in, channels, rate, error, channel))
        {
            std::lock_guard<std::mutex> l(j->m);
            j->error = error;
            j->state = 2;
            return;
        }
        j->progress = 0.02f;
        const auto r = analyzeSong(channels, rate, s, &j->progress, &j->cancel);
        channels.clear();
        if (! r.ok)
        {
            std::lock_guard<std::mutex> l(j->m);
            j->error = String(r.error);
            j->state = j->cancel.load() ? 3 : 2;
            return;
        }
        const auto json = songJson(r, s, in.getFullPathName(), tag, channel);
        out.getParentDirectory().createDirectory();
        const File tmp = out.getSiblingFile(out.getFileName() + ".part");
        const bool written = tmp.replaceWithText(json, false, false, "\n") && tmp.moveFileTo(out);
        std::lock_guard<std::mutex> l(j->m);
        if (! written)
        {
            j->error = "could not write " + out.getFullPathName();
            j->state = 2;
            return;
        }
        j->summary = obj({
            { "out", out.getFullPathName() }, { "bytes", static_cast<int64>(out.getSize()) },
            { "duration", r.duration }, { "bpm", r.bpm }, { "bpmConfidence", r.bpmConfidence },
            { "beats", static_cast<int>(r.beats.size()) }, { "onsets", static_cast<int>(r.onsets.size()) },
            { "key", String(noteName(r.key)) }, { "scale", r.scale == 0 ? "major" : r.scale == 1 ? "minor" : "" },
            { "keyStrength", r.keyStrength }, { "integrated", r.integrated }, { "loudnessRange", r.loudnessRange },
            { "curves", static_cast<int>(r.curves.names.size()) }, { "fps", r.curves.fps }, { "warning", String(r.warning) },
        });
        j->state = 1;
    });
    const auto id = job->id;
    jobs[id] = std::move(job);
    return obj({ { "ok", true }, { "jobId", id } });
}

var EssentiaService::songStatus(const String& jobId)
{
    std::lock_guard<std::mutex> lock(jobsLock);
    const auto it = jobs.find(jobId);
    if (it == jobs.end())
        return obj({ { "ok", false }, { "error", "no such job" } });
    auto& j = *it->second;
    static const char* const states[] = { "running", "done", "error", "cancelled" };
    std::lock_guard<std::mutex> l(j.m);
    return obj({ { "ok", true }, { "state", states[std::clamp(j.state.load(), 0, 3)] },
                 { "progress", static_cast<double>(j.progress.load()) }, { "error", j.error }, { "summary", j.summary } });
}

var EssentiaService::songCancel(const String& jobId)
{
    std::lock_guard<std::mutex> lock(jobsLock);
    const auto it = jobs.find(jobId);
    if (it == jobs.end())
        return obj({ { "ok", false }, { "error", "no such job" } });
    it->second->cancel = true;
    return obj({ { "ok", true } });
}

} // namespace strukture::ess
