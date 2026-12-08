#include "../src/NativeAudioAnalyzer.h"

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <iostream>
#include <initializer_list>
#include <map>
#include <thread>
#include <vector>

using namespace juce;

namespace {
bool fail(const String& message) {
    std::cerr << "FAIL: " << message << "\n";
    return false;
}

void addKick(AudioBuffer<float>& buffer, int start, double sampleRate, float gain = 1.0f) {
    const int totalSamples = buffer.getNumSamples();
    for (int i = 0; i < 2600 && start + i < totalSamples; ++i) {
        const float env = std::exp(-static_cast<float>(i) / 560.0f);
        const float body = 0.58f * std::sin(2.0f * MathConstants<float>::pi * 62.0f * static_cast<float>(i) / static_cast<float>(sampleRate)) * env;
        const float click = 0.38f * std::exp(-static_cast<float>(i) / 21.0f);
        const float previous = buffer.getSample(0, start + i);
        buffer.setSample(0, start + i, std::max(-0.98f, std::min(0.98f, previous + gain * (body + click))));
    }
}

void addHat(AudioBuffer<float>& buffer, int start, float gain = 1.0f) {
    const int totalSamples = buffer.getNumSamples();
    for (int i = 0; i < 720 && start + i < totalSamples; ++i) {
        const float polarity = (i & 1) ? -1.0f : 1.0f;
        const float previous = buffer.getSample(0, start + i);
        buffer.setSample(0, start + i, std::max(-0.98f, std::min(0.98f, previous + polarity * gain * 0.20f * std::exp(-static_cast<float>(i) / 95.0f))));
    }
}

void addChordPluck(AudioBuffer<float>& buffer, int start, double sampleRate, const std::vector<double>& frequencies, float gain = 0.32f) {
    const int totalSamples = buffer.getNumSamples();
    for (int i = 0; i < 5600 && start + i < totalSamples; ++i) {
        const float env = std::exp(-static_cast<float>(i) / 1850.0f);
        double sample = 0.0;
        for (double freq : frequencies) {
            sample += std::sin(2.0 * MathConstants<double>::pi * freq * static_cast<double>(i) / sampleRate);
        }
        sample /= static_cast<double>(std::max<size_t>(1, frequencies.size()));
        const float previous = buffer.getSample(0, start + i);
        buffer.setSample(0, start + i, std::max(-0.98f, std::min(0.98f, previous + static_cast<float>(sample) * env * gain)));
    }
}

bool writeBufferAsWav(const File& file, AudioBuffer<float>& buffer, double sampleRate) {
    file.deleteFile();
    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> stream(file.createOutputStream());
    if (! stream) return false;
    std::unique_ptr<AudioFormatWriter> writer(
        wav.createWriterFor(stream.get(), sampleRate, static_cast<unsigned int>(buffer.getNumChannels()), 16, {}, 0));
    if (! writer) return false;
    stream.release();
    return writer->writeFromAudioSampleBuffer(buffer, 0, buffer.getNumSamples());
}

bool writeClickFixture(const File& file, double bpm = 120.0, double durationSec = 8.0, bool denseHats = false, int kickEveryBeats = 1) {
    constexpr double sampleRate = 44100.0;
    const int totalSamples = static_cast<int>(sampleRate * durationSec);
    AudioBuffer<float> buffer(1, totalSamples);
    buffer.clear();

    const double beatSec = 60.0 / bpm;
    const int beatCount = static_cast<int>(std::floor(durationSec / beatSec));
    for (int beat = 0; beat < beatCount; ++beat) {
        const int start = static_cast<int>(beat * beatSec * sampleRate);
        if (kickEveryBeats <= 1 || (beat % kickEveryBeats) == 0) addKick(buffer, start, sampleRate);
        if (denseHats) {
            addHat(buffer, start, 0.55f);
            addHat(buffer, static_cast<int>((beat * beatSec + beatSec * 0.5) * sampleRate));
        }
    }

    return writeBufferAsWav(file, buffer, sampleRate);
}

bool writeDenseHatWeakKickFixture(const File& file, double bpm = 128.0, double durationSec = 12.0) {
    constexpr double sampleRate = 44100.0;
    const int totalSamples = static_cast<int>(sampleRate * durationSec);
    AudioBuffer<float> buffer(1, totalSamples);
    buffer.clear();

    const double beatSec = 60.0 / bpm;
    const int beatCount = static_cast<int>(std::floor(durationSec / beatSec));
    for (int beat = 0; beat < beatCount; ++beat) {
        const int start = static_cast<int>(beat * beatSec * sampleRate);
        addKick(buffer, start, sampleRate, 0.38f);
        addHat(buffer, start, 0.68f);
        addHat(buffer, static_cast<int>((beat * beatSec + beatSec * 0.25) * sampleRate), 0.42f);
        addHat(buffer, static_cast<int>((beat * beatSec + beatSec * 0.50) * sampleRate), 0.68f);
        addHat(buffer, static_cast<int>((beat * beatSec + beatSec * 0.75) * sampleRate), 0.42f);
    }

    return writeBufferAsWav(file, buffer, sampleRate);
}

bool writeShortWeakFixture(const File& file) {
    constexpr double sampleRate = 44100.0;
    constexpr double durationSec = 1.5;
    const int totalSamples = static_cast<int>(sampleRate * durationSec);
    AudioBuffer<float> buffer(1, totalSamples);
    buffer.clear();
    for (int i = 0; i < totalSamples; ++i) {
        const auto seed = static_cast<unsigned int>(i) * 1103515245u + 12345u;
        const float noise = static_cast<float>(seed & 0xffu) / 255.0f - 0.5f;
        buffer.setSample(0, i, noise * 0.002f);
    }
    return writeBufferAsWav(file, buffer, sampleRate);
}

std::vector<double> chordFreqs(int tonicPc, bool minor, int octave = 4) {
    const int intervals[] = { 0, minor ? 3 : 4, 7 };
    std::vector<double> out;
    const int bassMidi = octave * 12 + tonicPc;
    out.push_back(440.0 * std::pow(2.0, (static_cast<double>(bassMidi) - 69.0) / 12.0));
    out.push_back(440.0 * std::pow(2.0, (static_cast<double>(bassMidi + 12) - 69.0) / 12.0));
    for (int interval : intervals) {
        const int midi = (octave + 1) * 12 + tonicPc + interval;
        out.push_back(440.0 * std::pow(2.0, (static_cast<double>(midi) - 69.0) / 12.0));
    }
    return out;
}

bool writeHarmonicFixture(const File& file, int tonicPc, bool minor, double bpm = 120.0, double durationSec = 12.0, bool addDrums = false) {
    constexpr double sampleRate = 44100.0;
    const int totalSamples = static_cast<int>(sampleRate * durationSec);
    AudioBuffer<float> buffer(1, totalSamples);
    buffer.clear();
    const double beatSec = 60.0 / bpm;
    const int beatCount = static_cast<int>(std::floor(durationSec / beatSec));
    const auto freqs = chordFreqs(tonicPc, minor, tonicPc >= 6 ? 3 : 4);
    for (int beat = 0; beat < beatCount; ++beat) {
        const int start = static_cast<int>(beat * beatSec * sampleRate);
        addChordPluck(buffer, start, sampleRate, freqs, 0.38f);
        if (addDrums && (beat % 2) == 0) addKick(buffer, start, sampleRate, 0.38f);
    }
    return writeBufferAsWav(file, buffer, sampleRate);
}

bool writeTempoChangeFixture(const File& file) {
    constexpr double sampleRate = 44100.0;
    constexpr double durationSec = 36.0;
    constexpr double changeSec = 18.0;
    const int totalSamples = static_cast<int>(sampleRate * durationSec);
    AudioBuffer<float> buffer(1, totalSamples);
    buffer.clear();
    for (double t = 0.0; t < changeSec; t += 60.0 / 120.0) {
        addKick(buffer, static_cast<int>(t * sampleRate), sampleRate);
    }
    for (double t = changeSec; t < durationSec; t += 60.0 / 128.0) {
        addKick(buffer, static_cast<int>(t * sampleRate), sampleRate);
        addHat(buffer, static_cast<int>((t + (60.0 / 128.0) * 0.5) * sampleRate), 0.75f);
    }
    return writeBufferAsWav(file, buffer, sampleRate);
}

DynamicObject::Ptr makeModelHead(double bias, std::initializer_list<double> values) {
    auto obj = new DynamicObject();
    Array<var> weights;
    for (double value : values)
        weights.add(value);
    obj->setProperty("bias", bias);
    obj->setProperty("weights", var(weights));
    return obj;
}

DynamicObject::Ptr makeModelSmoothing(double base, std::initializer_list<double> values) {
    auto obj = makeModelHead(0.0, values);
    obj->setProperty("base", base);
    return obj;
}

File writeNativeModelCardFixture(const File& dir) {
    dir.deleteRecursively();
    if (! dir.createDirectory())
        return {};

    const File artifactFile = dir.getChildFile("analysis_net.native.json");
    {
        auto artifact = new DynamicObject();
        artifact->setProperty("schema", "strukture.analysis.native_model.v1");
        artifact->setProperty("modelId", "native_analyzer_signal_note_contract");
        artifact->setProperty("modelVersion", "0.2.0-note-contract");
        artifact->setProperty("featureSchemaVersion", "strukture.analysis.features.v1");
        Array<var> inputNames;
        inputNames.add("tempoConfidence");
        inputNames.add("keyConfidence");
        inputNames.add("onsetStrength");
        inputNames.add("spectralFlux");
        inputNames.add("transientConfidence");
        inputNames.add("duplicateClarity");
        inputNames.add("bassConfidence");
        inputNames.add("lowEndConfidence");
        artifact->setProperty("inputNames", var(inputNames));
        artifact->setProperty("cueConfidence", var(makeModelHead(0.25, {0.80, 0.40, 1.20, 0.95, 1.25, 0.40, 0.30, 0.20}).get()));
        artifact->setProperty("mapperSourceQuality", var(makeModelHead(0.10, {0.90, 0.60, 0.40, 0.35, 0.50, 0.50, 0.25, 0.25}).get()));
        artifact->setProperty("tempoTrust", var(makeModelHead(0.10, {1.40, 0.20, 0.40, 0.30, 0.30, 0.30, 0.10, 0.10}).get()));
        artifact->setProperty("keyTrust", var(makeModelHead(0.00, {0.10, 1.30, 0.10, 0.10, 0.10, 0.25, 0.20, 0.20}).get()));
        artifact->setProperty("recommendedSmoothingMs", var(makeModelSmoothing(96.0, {-10.0, -4.0, -18.0, -12.0, -18.0, 8.0, 5.0, 5.0}).get()));
        if (! artifactFile.replaceWithText(JSON::toString(var(artifact), true)))
            return {};
    }

    const File cardFile = dir.getChildFile("model_card.json");
    {
        auto card = new DynamicObject();
        card->setProperty("modelId", "native_analyzer_signal_note_contract");
        card->setProperty("modelVersion", "0.2.0-note-contract");
        card->setProperty("featureSchemaVersion", "strukture.analysis.features.v1");
        card->setProperty("artifactPath", artifactFile.getFileName());
        card->setProperty("artifactFormat", "native_json");
        if (! cardFile.replaceWithText(JSON::toString(var(card), true)))
            return {};
    }

    return cardFile;
}

var runAnalysisForFixture(NativeAudioAnalyzer& analyzer, const File& fixture, const File& modelCard = {}) {
    auto options = new DynamicObject();
    options->setProperty("deepAnalysis", false);
    if (modelCard.existsAsFile())
        options->setProperty("modelCardPath", modelCard.getFullPathName());
    const String jobId = analyzer.startAnalysis(fixture, var(options));
    if (jobId.isEmpty()) return {};

    var status;
    for (int i = 0; i < 160; ++i) {
        status = analyzer.getStatus(jobId);
        auto* obj = status.getDynamicObject();
        if (obj && obj->getProperty("state").toString() == "complete") return obj->getProperty("result");
        if (obj && obj->getProperty("state").toString() == "error") return status;
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
    }
    return status;
}

bool expectBpm(const var& result, double expected, const String& label) {
    auto* resultObj = result.getDynamicObject();
    if (! resultObj) return fail(label + ": missing result object");
    const double bpm = static_cast<double>(resultObj->getProperty("bpm"));
    if (std::abs(bpm - expected) > 1.0) {
        String candidatesText;
        if (auto* analysisObj = resultObj->getProperty("analysis").getDynamicObject()) {
            if (auto* tempoObj = analysisObj->getProperty("tempo").getDynamicObject()) {
                if (auto* candidates = tempoObj->getProperty("candidates").getArray()) {
                    for (const auto& c : *candidates) {
                        auto* obj = c.getDynamicObject();
                        if (!obj) continue;
                        candidatesText += " " + String(static_cast<double>(obj->getProperty("bpm")), 2)
                            + "@" + String(static_cast<double>(obj->getProperty("score")), 3);
                    }
                }
                if (auto* diagnostics = tempoObj->getProperty("diagnostics").getDynamicObject()) {
                    if (auto* intervals = diagnostics->getProperty("firstPeakIntervals").getArray()) {
                        candidatesText += " intervals:";
                        for (int i = 0; i < std::min(8, intervals->size()); ++i) {
                            candidatesText += " " + String(static_cast<double>((*intervals)[i]), 3);
                        }
                    }
                }
            }
        }
        return fail(label + ": expected BPM near " + String(expected, 2) + ", got " + String(bpm, 2) + " candidates:" + candidatesText);
    }

    auto* analysisObj = resultObj->getProperty("analysis").getDynamicObject();
    if (! analysisObj) return fail(label + ": missing analysis object");
    auto* tempoObj = analysisObj->getProperty("tempo").getDynamicObject();
    if (! tempoObj) return fail(label + ": missing tempo truth");
    if (static_cast<double>(tempoObj->getProperty("confidence")) <= 0.0) {
        return fail(label + ": tempo confidence was not populated");
    }
    auto* candidates = tempoObj->getProperty("candidates").getArray();
    if (! candidates || candidates->isEmpty()) return fail(label + ": no tempo candidates");
    if (tempoObj->getProperty("lockState").toString().isEmpty()) {
        return fail(label + ": tempo lockState was not populated");
    }
    auto* methodScores = tempoObj->getProperty("methodScores").getDynamicObject();
    if (! methodScores) return fail(label + ": missing tempo method scores");
    return true;
}

int countNotesWithSignalKey(const var& result, std::initializer_list<const char*> keys) {
    auto* resultObj = result.getDynamicObject();
    auto* notes = resultObj ? resultObj->getProperty("notes").getArray() : nullptr;
    if (! notes) return 0;
    int count = 0;
    for (const auto& note : *notes) {
        auto* obj = note.getDynamicObject();
        if (! obj) continue;
        const String signalKey = obj->getProperty("signalKey").toString();
        for (const char* key : keys) {
            if (signalKey == key) { ++count; break; }
        }
    }
    return count;
}

bool expectNativeNotesAreClean(const var& result) {
    auto* resultObj = result.getDynamicObject();
    if (! resultObj) return fail("Missing result object");
    auto* notes = resultObj->getProperty("notes").getArray();
    if (! notes || notes->isEmpty()) return fail("No generated notes");

    std::map<int, std::vector<std::pair<double, double>>> byLane;
    for (const auto& note : *notes) {
        auto* obj = note.getDynamicObject();
        if (! obj) return fail("Generated note is not an object");
        const int lane = static_cast<int>(obj->getProperty("lane"));
        const double start = static_cast<double>(obj->getProperty("startBeat"));
        const double dur = static_cast<double>(obj->getProperty("durationBeats"));
        const double grid = start / 0.25;
        if (std::abs(grid - std::round(grid)) > 1e-6) return fail("Generated note is off the 1/16 grid");
        if (dur <= 0.0) return fail("Generated note has invalid duration");
        if (obj->getProperty("source").toString().isEmpty()) return fail("Generated note is missing source metadata");
        byLane[lane].push_back({ start, start + dur });
    }

    for (auto& lane : byLane) {
        auto& spans = lane.second;
        std::sort(spans.begin(), spans.end());
        for (size_t i = 1; i < spans.size(); ++i) {
            if (spans[i].first < spans[i - 1].second - 1e-6) return fail("Generated notes overlap on lane " + String(lane.first));
        }
    }

    auto* lanes = resultObj->getProperty("noteLanes").getArray();
    if (! lanes) return fail("Missing note lanes");
    bool hasLow = false, hasMid = false, hasHigh = false, hasVocals = false;
    for (const auto& lane : *lanes) {
        auto* obj = lane.getDynamicObject();
        const String id = obj ? obj->getProperty("id").toString() : "";
        const String name = obj ? obj->getProperty("name").toString() : "";
        hasLow = hasLow || name == "Low";
        hasMid = hasMid || name == "Mid";
        hasHigh = hasHigh || name == "High";
        hasVocals = hasVocals || id == "lane_vocals" || name == "Vocals";
    }
    if (!hasLow || !hasMid || !hasHigh) return fail("Low/Mid/High native note lanes missing");
    if (!hasVocals) return fail("Vocals native note lane missing");

    auto* analysisObj = resultObj->getProperty("analysis").getDynamicObject();
    auto* laneObj = analysisObj ? analysisObj->getProperty("lanes").getDynamicObject() : nullptr;
    auto* vocalSeries = laneObj ? laneObj->getProperty("vocals").getArray() : nullptr;
    if (! vocalSeries || vocalSeries->isEmpty()) return fail("Analysis vocals lane missing");

    double chromaPeak = 0.0;
    for (int pc = 0; pc < 12; ++pc) {
        auto* series = laneObj ? laneObj->getProperty("chroma" + String(pc)).getArray() : nullptr;
        if (! series || series->isEmpty()) return fail("Analysis chroma lane " + String(pc) + " missing");
        for (const auto& v : *series) {
            const double d = static_cast<double>(v);
            if (d < -0.0001 || d > 1.0001) return fail("Chroma lane " + String(pc) + " out of range");
            chromaPeak = std::max(chromaPeak, d);
        }
    }
    if (chromaPeak <= 0.0) return fail("Chroma lanes are all zero for tonal fixture");
    return true;
}

bool expectKey(const var& result, const String& expected, const String& label, bool allowLowConfidenceRelative = false) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* keyObj = analysisObj ? analysisObj->getProperty("key").getDynamicObject() : nullptr;
    if (!keyObj) return fail(label + ": missing key object");
    const String primary = keyObj->getProperty("primaryKey").toString();
    const double confidence = static_cast<double>(keyObj->getProperty("confidence"));
    auto* chroma = keyObj->getProperty("chromaProfile").getArray();
    auto* alternates = keyObj->getProperty("alternates").getArray();
    if (!chroma || chroma->size() != 12) return fail(label + ": missing 12-bin chroma profile");
    if (!alternates || alternates->isEmpty()) return fail(label + ": missing key alternates");
    if (primary == expected && confidence > 0.02) return true;
    if (allowLowConfidenceRelative && confidence < 0.35) return true;
    return fail(label + ": expected key " + expected + ", got " + primary + " confidence=" + String(confidence, 3));
}

bool expectMapperSources(const var& result) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* sources = analysisObj ? analysisObj->getProperty("mapperSources").getArray() : nullptr;
    if (!sources || sources->isEmpty()) return fail("Missing mapper source registry");
    bool hasKeyTonic = false;
    bool hasKeyConfidence = false;
    bool hasTrainedQuality = false;
    bool hasSignalSemantics = false;
    bool keyStateIsNotBeat = false;
    bool transportBeatIsBeat = false;
    for (const auto& source : *sources) {
        auto* obj = source.getDynamicObject();
        const String id = obj ? obj->getProperty("id").toString() : "";
        hasKeyTonic = hasKeyTonic || id == "ana_key_tonic";
        hasKeyConfidence = hasKeyConfidence || id == "ana_key_confidence";
        if (obj && id == "ana_key_tonic")
            keyStateIsNotBeat = obj->getProperty("signalCategory").toString() != "beat";
        if (obj && id == "transport_beat_phase")
            transportBeatIsBeat = obj->getProperty("signalCategory").toString() == "beat";
        if (obj && obj->hasProperty("sourceQuality") && obj->hasProperty("trainedConfidence") && obj->hasProperty("featureProvenance"))
            hasTrainedQuality = true;
        if (obj && obj->hasProperty("signalCategory") && obj->hasProperty("evaluationMode")
            && obj->getProperty("intervalPolicy").toString() == "half_open")
            hasSignalSemantics = true;
    }
    if (!hasKeyTonic || !hasKeyConfidence) return fail("Mapper source registry missing key sources");
    if (!keyStateIsNotBeat || !transportBeatIsBeat) return fail("Mapper signal categories misclassify key or beat state");
    if (!hasTrainedQuality) return fail("Mapper source registry missing trained quality fields");
    if (!hasSignalSemantics) return fail("Mapper source registry missing native signal semantics metadata");
    return true;
}

bool expectTrainingMetadata(const var& result) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* trainingObj = analysisObj ? analysisObj->getProperty("training").getDynamicObject() : nullptr;
    auto* outputsObj = analysisObj ? analysisObj->getProperty("modelOutputs").getDynamicObject() : nullptr;
    if (!trainingObj) return fail("Missing trained analysis runtime metadata");
    if (!outputsObj) return fail("Missing trained analysis modelOutputs");
    if (trainingObj->getProperty("featureSchemaVersion").toString() != "strukture.analysis.features.v1")
        return fail("Training metadata has wrong feature schema");
    const bool active = static_cast<bool>(trainingObj->getProperty("active"));
    const String source = outputsObj->getProperty("source").toString();
    if (active && source != "native_trained_json")
        return fail("Active trained model should report native_trained_json source");
    if (! active && source != "deterministic_native")
        return fail("Fallback model outputs should use deterministic_native source");
    auto* mapperOutputs = outputsObj->getProperty("mapperSources").getDynamicObject();
    if (! mapperOutputs || ! mapperOutputs->hasProperty("sourceQuality") || ! mapperOutputs->hasProperty("recommendedSmoothingMs"))
        return fail("Model outputs missing mapper source quality");

    auto* notes = resultObj ? resultObj->getProperty("notes").getArray() : nullptr;
    if (!notes || notes->isEmpty()) return fail("No notes available for metadata check");
    auto* noteObj = (*notes)[0].getDynamicObject();
    if (!noteObj || !noteObj->hasProperty("mlConfidence") || !noteObj->hasProperty("nativeConfidence") || !noteObj->hasProperty("humanAdjusted"))
        return fail("Generated note missing trained/native confidence metadata");
    const String noteSource = noteObj->getProperty("source").toString();
    if (active && noteSource != "trained_analysis")
        return fail("Generated note should use trained_analysis source when native model is active");
    return true;
}

bool expectTrainedModelNotesCorrelate(const var& result) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* trainingObj = analysisObj ? analysisObj->getProperty("training").getDynamicObject() : nullptr;
    auto* outputsObj = analysisObj ? analysisObj->getProperty("modelOutputs").getDynamicObject() : nullptr;
    if (! trainingObj || ! outputsObj) return fail("Trained model result missing metadata");
    if (! static_cast<bool>(trainingObj->getProperty("active")))
        return fail("Native JSON model card did not activate trained analysis");
    if (outputsObj->getProperty("source").toString() != "native_trained_json")
        return fail("Active trained analysis did not report native_trained_json source");
    auto* signalOutputs = outputsObj->getProperty("signalNotes").getDynamicObject();
    const double trainedCueConfidence = signalOutputs ? static_cast<double>(signalOutputs->getProperty("trainedCueConfidence")) : 0.0;
    if (trainedCueConfidence <= 0.0) return fail("Active trained analysis did not emit cue confidence");

    auto* notes = resultObj->getProperty("notes").getArray();
    if (! notes || notes->isEmpty()) return fail("Active trained analysis generated no notes");
    for (const auto& note : *notes) {
        auto* noteObj = note.getDynamicObject();
        if (! noteObj) continue;
        if (noteObj->getProperty("source").toString() != "trained_analysis")
            return fail("Generated note did not preserve trained_analysis source");
        if (noteObj->getProperty("modelVersion").toString() != "0.2.0-note-contract")
            return fail("Generated note did not preserve trained model version");
        const double mlConfidence = static_cast<double>(noteObj->getProperty("mlConfidence"));
        const double nativeConfidence = static_cast<double>(noteObj->getProperty("nativeConfidence"));
        if (mlConfidence <= 0.0 || nativeConfidence <= 0.0)
            return fail("Generated note is missing model/native confidence values");
        auto* featureSummary = noteObj->getProperty("featureSummary").getDynamicObject();
        if (! featureSummary || ! featureSummary->hasProperty("modelCueConfidence"))
            return fail("Generated note feature summary missing model cue confidence");
        const double noteCueConfidence = static_cast<double>(featureSummary->getProperty("modelCueConfidence"));
        if (std::abs(noteCueConfidence - trainedCueConfidence) > 1e-6)
            return fail("Native JSON note cue confidence did not match model output cue confidence");
        return true;
    }
    return fail("No generated note object available for trained model correlation");
}

bool expectTempoChangeMarker(const var& result, double expectedSec) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* tempoObj = analysisObj ? analysisObj->getProperty("tempo").getDynamicObject() : nullptr;
    auto* markers = tempoObj ? tempoObj->getProperty("tempoChangeMarkers").getArray() : nullptr;
    if (!markers || markers->isEmpty()) {
        String candidatesText;
        auto* candidates = tempoObj ? tempoObj->getProperty("candidates").getArray() : nullptr;
        if (candidates) {
            for (const auto& c : *candidates) {
                auto* obj = c.getDynamicObject();
                if (!obj) continue;
                candidatesText += " " + String(static_cast<double>(obj->getProperty("bpm")), 2)
                    + "@" + String(static_cast<double>(obj->getProperty("confidence")), 3);
            }
        }
        return fail("Tempo-change fixture produced no tempo-change markers; candidates:" + candidatesText);
    }
    String details;
    for (const auto& marker : *markers) {
        auto* obj = marker.getDynamicObject();
        const double t = obj ? static_cast<double>(obj->getProperty("timeSec")) : -9999.0;
        const double bpm = obj ? static_cast<double>(obj->getProperty("bpm")) : 0.0;
        details += " " + String(t, 2) + "s@" + String(bpm, 2);
        if (std::abs(t - expectedSec) <= 6.0) return true;
    }
    return fail("Tempo-change marker was not near " + String(expectedSec, 1) + " sec; markers:" + details);
}

bool expectNoTempoChanges(const var& result, const String& label) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* tempoObj = analysisObj ? analysisObj->getProperty("tempo").getDynamicObject() : nullptr;
    auto* markers = tempoObj ? tempoObj->getProperty("tempoChangeMarkers").getArray() : nullptr;
    if (markers && !markers->isEmpty()) return fail(label + ": unexpected tempo-change marker on steady fixture");
    return true;
}

bool expectTempoCandidateNear(const var& result, double expected, const String& label) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* tempoObj = analysisObj ? analysisObj->getProperty("tempo").getDynamicObject() : nullptr;
    auto* candidates = tempoObj ? tempoObj->getProperty("candidates").getArray() : nullptr;
    if (!candidates) return fail(label + ": missing tempo candidates");
    for (const auto& candidate : *candidates) {
        auto* obj = candidate.getDynamicObject();
        const double bpm = obj ? static_cast<double>(obj->getProperty("bpm")) : 0.0;
        if (std::abs(bpm - expected) <= 2.0) return true;
    }
    return fail(label + ": missing candidate near " + String(expected, 2));
}

bool expectTempoLockState(const var& result, std::initializer_list<const char*> allowed, const String& label) {
    auto* resultObj = result.getDynamicObject();
    auto* analysisObj = resultObj ? resultObj->getProperty("analysis").getDynamicObject() : nullptr;
    auto* tempoObj = analysisObj ? analysisObj->getProperty("tempo").getDynamicObject() : nullptr;
    const String lockState = tempoObj ? tempoObj->getProperty("lockState").toString() : "";
    for (const char* candidate : allowed) {
        if (lockState == candidate) return true;
    }
    return fail(label + ": unexpected lock state " + lockState);
}
}

int main() {
    NativeAudioAnalyzer analyzer;

    const struct Case { const char* name; double bpm; bool denseHats; int kickEveryBeats; double durationSec; } cases[] = {
        { "steady_90", 90.0, false, 1, 10.0 },
        { "steady_120", 120.0, false, 1, 10.0 },
        { "steady_128_dense", 128.0, true, 1, 10.0 },
        { "steady_140", 140.0, true, 1, 10.0 },
        { "steady_152", 152.0, true, 1, 10.0 },
        { "sparse_100", 100.0, false, 2, 16.0 },
        { "trap_140", 140.0, true, 2, 16.0 },
    };

    int totalNotes = 0;
    for (const auto& c : cases) {
        const File fixture = File::getCurrentWorkingDirectory()
            .getChildFile(String("strukture_native_analysis_") + c.name + ".wav");
        if (! writeClickFixture(fixture, c.bpm, c.durationSec, c.denseHats, c.kickEveryBeats)) return fail("Unable to write WAV fixture " + String(c.name)) ? 0 : 1;

        const var result = runAnalysisForFixture(analyzer, fixture);
        auto* maybeStatus = result.getDynamicObject();
        if (maybeStatus && maybeStatus->hasProperty("state") && maybeStatus->getProperty("state").toString() != "complete") {
            return fail(String(c.name) + ": " + maybeStatus->getProperty("message").toString()) ? 0 : 1;
        }

        if (String(c.name).startsWith("trap_")) {
            if (! expectTempoCandidateNear(result, 70.0, c.name)) return 1;
            if (! expectTempoCandidateNear(result, 140.0, c.name)) return 1;
            if (! expectTempoLockState(result, { "ambiguous", "locked" }, c.name)) return 1;
        } else if (! expectBpm(result, c.bpm, c.name)) return 1;
        if (! expectNoTempoChanges(result, c.name)) return 1;
        if (! expectNativeNotesAreClean(result)) return 1;
        if (! expectMapperSources(result)) return 1;
        if (! expectTrainingMetadata(result)) return 1;

        auto* resultObj = result.getDynamicObject();
        auto* noteArray = resultObj ? resultObj->getProperty("notes").getArray() : nullptr;
        totalNotes += noteArray ? noteArray->size() : 0;
        fixture.deleteFile();
    }

    {
        const File fixture = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_trained_model_contract.wav");
        const File modelDir = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_model_contract");
        const File modelCard = writeNativeModelCardFixture(modelDir);
        if (! modelCard.existsAsFile()) return fail("Unable to write native model card fixture") ? 0 : 1;
        if (! writeClickFixture(fixture, 126.0, 10.0, true, 1)) return fail("Unable to write trained model contract fixture") ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture, modelCard);
        if (! expectBpm(result, 126.0, "trained_model_contract")) return 1;
        if (! expectNativeNotesAreClean(result)) return 1;
        if (! expectTrainingMetadata(result)) return 1;
        if (! expectTrainedModelNotesCorrelate(result)) return 1;
        fixture.deleteFile();
        modelDir.deleteRecursively();
    }

    {
        const File fixture = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_dense_hat_weak_kick.wav");
        if (! writeDenseHatWeakKickFixture(fixture)) return fail("Unable to write dense hat weak kick fixture") ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture);
        if (! expectBpm(result, 128.0, "dense_hat_weak_kick")) return 1;
        if (! expectNoTempoChanges(result, "dense_hat_weak_kick")) return 1;
        if (countNotesWithSignalKey(result, { "hihat", "high" }) <= 0) {
            String diag;
            if (auto* resultObj = result.getDynamicObject())
                if (auto* analysisObj = resultObj->getProperty("analysis").getDynamicObject())
                    if (auto* lanesObj = analysisObj->getProperty("lanes").getDynamicObject())
                        if (auto* highArr = lanesObj->getProperty("high").getArray()) {
                            double maxV = 0.0, sum = 0.0;
                            for (const auto& v : *highArr) { const double d = static_cast<double>(v); maxV = std::max(maxV, d); sum += d; }
                            diag = " high lane max=" + String(maxV, 4) + " mean=" + String(sum / std::max(1, highArr->size()), 4);
                        }
            return fail("dense hats should generate high/hihat Signal Notes via adaptive thresholds" + diag) ? 0 : 1;
        }
        fixture.deleteFile();
    }

    {
        const File fixture = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_short_weak.wav");
        if (! writeShortWeakFixture(fixture)) return fail("Unable to write short weak fixture") ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture);
        if (! expectTempoLockState(result, { "unknown", "weak" }, "short_weak")) return 1;
        if (countNotesWithSignalKey(result, { "hihat", "high" }) > 0)
            return fail("near-silent audio should not generate high/hihat notes from the adaptive floor") ? 0 : 1;
        fixture.deleteFile();
    }

    {
        const File fixture = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_tempo_change.wav");
        if (! writeTempoChangeFixture(fixture)) return fail("Unable to write tempo-change fixture") ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture);
        if (! expectTempoChangeMarker(result, 18.0)) return 1;
        if (! expectNativeNotesAreClean(result)) return 1;
        fixture.deleteFile();
    }

    {
        const File fixture = File::getCurrentWorkingDirectory().getChildFile("strukture_native_analysis_no_drum_melodic.wav");
        if (! writeHarmonicFixture(fixture, 0, false, 110.0, 14.0, false)) return fail("Unable to write no-drum melodic fixture") ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture);
        if (! expectBpm(result, 110.0, "no_drum_melodic")) return 1;
        if (! expectKey(result, "C major", "no_drum_melodic", true)) return 1;
        fixture.deleteFile();
    }

    const struct KeyCase { const char* name; int pc; bool minor; const char* expected; } keyCases[] = {
        { "key_c_major", 0, false, "C major" },
        { "key_a_minor", 9, true, "A minor" },
        { "key_fs_minor", 6, true, "F# minor" },
        { "key_bb_major", 10, false, "Bb major" },
    };
    for (const auto& c : keyCases) {
        const File fixture = File::getCurrentWorkingDirectory()
            .getChildFile(String("strukture_native_analysis_") + c.name + ".wav");
        if (! writeHarmonicFixture(fixture, c.pc, c.minor, 120.0, 10.0, true)) return fail("Unable to write key fixture " + String(c.name)) ? 0 : 1;
        const var result = runAnalysisForFixture(analyzer, fixture);
        if (! expectKey(result, c.expected, c.name, true)) return 1;
        if (! expectMapperSources(result)) return 1;
        fixture.deleteFile();
    }

    std::cout << "PASS native audio analyzer: tempo_cases=" << (sizeof(cases) / sizeof(cases[0]))
              << " notes=" << totalNotes << "\n";
    return 0;
}
