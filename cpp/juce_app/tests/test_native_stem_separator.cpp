#include "../src/NativeStemSeparator.h"
#include "../src/StemEngine.h"
#include <juce_audio_formats/juce_audio_formats.h>

#include <cstdlib>
#include <iostream>
#include <vector>

using namespace juce;

namespace
{
bool fail(const String& message)
{
    std::cerr << message << "\n";
    return false;
}

int indexOfToken(const StringArray& args, const String& token)
{
    for (int i = 0; i < args.size(); ++i)
        if (args[i] == token) return i;
    return -1;
}

bool testDemucsArguments(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File cache("/tmp/strukture_test/cache");

    const auto args = separator.buildArguments("python3", input, output, cache, {}, "htdemucs", {});
    if (indexOfToken(args, "demucs") < 0)
        return fail("demucs args missing 'demucs' module token");
    const int modelFlag = indexOfToken(args, "-n");
    if (modelFlag < 0 || args[modelFlag + 1] != "htdemucs")
        return fail("demucs args missing '-n htdemucs'");
    if (indexOfToken(args, "--two-stems") >= 0)
        return fail("demucs args added --two-stems without a two-stem request");
    const int outFlag = indexOfToken(args, "-o");
    if (outFlag < 0 || args[outFlag + 1] != output.getFullPathName())
        return fail("demucs args missing output dir");
    if (args[args.size() - 1] != input.getFullPathName())
        return fail("demucs args must end with the input path");
    return true;
}

bool testDemucsTwoStemArguments(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File cache("/tmp/strukture_test/cache");

    const auto args = separator.buildArguments("python3", input, output, cache, {}, "htdemucs", "vocals");
    const int twoStemFlag = indexOfToken(args, "--two-stems");
    if (twoStemFlag < 0 || args[twoStemFlag + 1] != "vocals")
        return fail("two-stem demucs args missing '--two-stems vocals'");
    const int outFlag = indexOfToken(args, "-o");
    if (twoStemFlag > outFlag && outFlag >= 0)
        return fail("--two-stems must come before the output flag");
    return true;
}

// GPU STEMS [0.52.2]: the engine's device reaches Demucs as -d; no device (or an unknown one) leaves Demucs to choose
bool testDemucsDeviceArguments(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File cache("/tmp/strukture_test/cache");

    for (const auto* device : { "cuda", "mps", "cpu" })
    {
        const auto args = separator.buildArguments("python3", input, output, cache, {}, "htdemucs", {}, {}, device);
        const int deviceFlag = indexOfToken(args, "-d");
        if (deviceFlag < 0 || args[deviceFlag + 1] != device)
            return fail("demucs args missing '-d " + String(device) + "'");
        if (deviceFlag > indexOfToken(args, "-o"))
            return fail("-d must come before the output flag");
        if (args[args.size() - 1] != input.getFullPathName())
            return fail("demucs args with a device must still end with the input path");
    }
    for (const auto* device : { "", "gpu", "cuda:0", "CUDA" })
        if (indexOfToken(separator.buildArguments("python3", input, output, cache, {}, "htdemucs", {}, {}, device), "-d") >= 0)
            return fail("demucs args passed -d for the device '" + String(device) + "'");
    if (! separator.buildCommand("python3", input, output, cache, {}, "htdemucs", {}, {}, "cuda").contains(" -d cuda "))
        return fail("buildCommand must show -d cuda");
    return true;
}

bool testStemsProbeLine()
{
    String device, gpu, cuda, note;
    if (! StemEngine::parseStemsProbeLine(R"({"stems": true, "device": "cuda", "gpu": "NVIDIA GeForce RTX 5090 Laptop GPU", "cuda": "12.8", "note": ""})",
                                          device, gpu, cuda, note)
        || device != "cuda" || gpu != "NVIDIA GeForce RTX 5090 Laptop GPU" || cuda != "12.8" || note.isNotEmpty())
        return fail("the probe's CUDA line must parse");
    if (! StemEngine::parseStemsProbeLine(R"({"stems": true, "device": "cpu", "gpu": "", "cuda": "", "note": "the GPU did not run: no kernel image"})",
                                          device, gpu, cuda, note)
        || device != "cpu" || note != "the GPU did not run: no kernel image")
        return fail("the probe's CPU line must parse with its note");
    if (! StemEngine::parseStemsProbeLine(R"({"stems": true, "device": "vulkan"})", device, gpu, cuda, note) || device != "cpu")
        return fail("an unknown device must read as the CPU");
    for (const auto* line : { "demucs 4.1.0 torch 2.11.0+cu128", R"({"version": "1.2.1", "cuda": 1})", R"({"stems": false, "device": "cuda"})", "" })
        if (StemEngine::parseStemsProbeLine(line, device, gpu, cuda, note))
            return fail("parsed a line that is not the probe's: " + String(line));
    return true;
}

bool testDemucsSixStemModel(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File cache("/tmp/strukture_test/cache");

    const auto args = separator.buildArguments("python3", input, output, cache, {}, "htdemucs_6s", {});
    const int modelFlag = indexOfToken(args, "-n");
    if (modelFlag < 0 || args[modelFlag + 1] != "htdemucs_6s")
        return fail("six-stem demucs args missing '-n htdemucs_6s'");
    return true;
}

bool testDemucsPinnedLocalRepository(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File cache("/tmp/strukture_test/cache");
    const File repo("/tmp/strukture_test/models/demucs");
    const auto args = separator.buildArguments("python3", input, output, cache, {}, "htdemucs", {}, repo);
    const int repoFlag = indexOfToken(args, "--repo");
    if (repoFlag < 0 || args[repoFlag + 1] != repo.getFullPathName())
        return fail("pinned Demucs invocation must bind a local model repository");
    return true;
}

bool testDemucsLocalModelKey()
{
    if (NativeStemSeparator::localDemucsModelKey("955717e8-8726e21a.th") != "955717e8")
        return fail("Demucs local model key must use the signature prefix expected by --repo");
    if (NativeStemSeparator::localDemucsModelKey("unsafe name-8726e21a.th").isNotEmpty())
        return fail("Demucs local model key must reject unsafe signatures");
    if (NativeStemSeparator::localDemucsModelKey("htdemucs-8726e21a.th").isNotEmpty())
        return fail("Demucs local model key must require an eight-character hexadecimal signature");
    if (NativeStemSeparator::localDemucsModelKey("955717e8-nothex12.th").isNotEmpty())
        return fail("Demucs local model key must require a hexadecimal filename checksum suffix");
    if (! NativeStemSeparator::localDemucsModelChecksumMatches(
            "955717e8-8726e21a.th",
            "8726e21a00000000000000000000000000000000000000000000000000000000"))
        return fail("Demucs filename checksum must bind to the model SHA-256 prefix");
    if (NativeStemSeparator::localDemucsModelChecksumMatches(
            "955717e8-8726e21a.th",
            "ffffffff00000000000000000000000000000000000000000000000000000000"))
        return fail("Demucs filename checksum mismatch must be rejected before execution");
    return true;
}

bool testStagedSourceIdentityGuard()
{
    const auto root = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture_source_identity_test_" + Uuid().toString());
    root.createDirectory();
    const auto source = root.getChildFile("source.wav");
    source.replaceWithText("immutable-source");
    const auto sha256 = strukture::helpers::NativeHelperJobService::sha256File(source);
    bool ok = NativeStemSeparator::sourceIdentityMatches(source, sha256);
    source.replaceWithText("mutated-source");
    ok = ok && ! NativeStemSeparator::sourceIdentityMatches(source, sha256);
    root.deleteRecursively();
    return ok || fail("staged source identity guard did not reject mutation");
}

bool testMdxArguments(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture_test/song.wav");
    const File output("/tmp/strukture_test/stems");
    const File modelsDir("/tmp/strukture_test/models/mdx");

    const auto args = separator.buildMdxArguments("python3", input, output, modelsDir, "UVR-MDX-NET-Inst_HQ_3.onnx");
    if (indexOfToken(args, "audio_separator.utils.cli") < 0)
        return fail("mdx args missing audio_separator.utils.cli module token");
    const int modelFlag = indexOfToken(args, "--model_filename");
    if (modelFlag < 0 || args[modelFlag + 1] != "UVR-MDX-NET-Inst_HQ_3.onnx")
        return fail("mdx args missing '--model_filename'");
    const int dirFlag = indexOfToken(args, "--model_file_dir");
    if (dirFlag < 0 || args[dirFlag + 1] != modelsDir.getFullPathName())
        return fail("mdx args missing '--model_file_dir'");
    const int outFlag = indexOfToken(args, "--output_dir");
    if (outFlag < 0 || args[outFlag + 1] != output.getFullPathName())
        return fail("mdx args missing '--output_dir'");
    if (indexOfToken(args, input.getFullPathName()) < 0)
        return fail("mdx args missing input path");
    return true;
}

bool testCommandQuoting(const NativeStemSeparator& separator)
{
    const File input("/tmp/strukture test/song take 1.wav");
    const File output("/tmp/strukture test/stems");
    const File cache("/tmp/strukture_test/cache");

    const auto command = separator.buildCommand("python3", input, output, cache, {}, "htdemucs", "vocals");
    if (! command.contains("\"" + input.getFullPathName() + "\""))
        return fail("buildCommand must quote paths containing spaces");
    if (! command.contains("--two-stems vocals"))
        return fail("buildCommand missing --two-stems vocals");
    return true;
}

bool testProcessProgressParsing()
{
    const auto parsed = NativeStemSeparator::progressFromProcessOutput(
        "Loading model\rSeparating track 37.5%\n", 0.25);
    if (parsed < 0.48 || parsed > 0.49)
        return fail("separator percent output was not mapped into the separation phase");
    if (NativeStemSeparator::progressFromProcessOutput("still working", 0.44) != 0.44)
        return fail("separator output without percent must preserve prior progress");
    if (NativeStemSeparator::stageFromProcessOutput("Downloading checkpoint") != "model_setup")
        return fail("checkpoint output must report model_setup stage");
    if (NativeStemSeparator::stageFromProcessOutput("Writing stems") != "writing_stems")
        return fail("writer output must report writing_stems stage");
    return true;
}

/** A separator's progress reaches the LOG a whole line at a time, as soon as the line is written. JUCE's
    readProcessOutput waits until the buffer it is handed is full: 512 bytes at a time cut lines in the middle. */
bool testProcessOutputComesInWholeLines()
{
#if JUCE_WINDOWS
    const StringArray command { "cmd.exe", "/d", "/c", "for /L %i in (100,1,199) do @echo separating on the GPU: %i of 199" };
#else
    const StringArray command { "/bin/sh", "-c", "i=100; while [ $i -le 199 ]; do echo \"separating on the GPU: $i of 199\"; i=$((i+1)); done; printf 'no line end'" };
#endif
    ChildProcess process;
    if (! process.start(command, ChildProcess::wantStdOut | ChildProcess::wantStdErr))
        return fail("could not start the process that writes lines");
    int64 bytes = 0;
    StringArray lines;
    NativeStemSeparator::readProcessLines(process, [&bytes] { ++bytes; }, [&lines](const String& text) {
        if (text.trim().isNotEmpty()) lines.add(text.trim());
    });
#if ! JUCE_WINDOWS
    if (lines.isEmpty() || lines[lines.size() - 1] != "no line end")
        return fail("the end of the output without a line end was lost");
    lines.remove(lines.size() - 1);
#endif
    if (lines.size() != 100)
        return fail("expected 100 lines, got " + String(lines.size()));
    for (int i = 0; i < lines.size(); ++i)
        if (lines[i] != "separating on the GPU: " + String(100 + i) + " of 199")
            return fail("a line of the process was cut: '" + lines[i] + "'");
    if (bytes < 100 * 34)
        return fail("the process's output did not count as a sign of life");
    return true;
}

bool testConcurrentStartsAreRejected()
{
    const auto root = File::getSpecialLocation(File::tempDirectory)
        .getChildFile("strukture_stem_capacity_test_" + Uuid().toString());
    root.createDirectory();
    const auto source = root.getChildFile("source.wav");
    MemoryBlock bytes(4 * 1024 * 1024, true);
    if (! source.replaceWithData(bytes.getData(), bytes.getSize()))
        return fail("could not create capacity-test source");

    bool ok = true;
    {
        NativeStemSeparator separator(root.getChildFile("spool"));
        var options(new DynamicObject());
        options.getDynamicObject()->setProperty("outputDir", root.getChildFile("stems").getFullPathName());
        const auto first = separator.startSeparation(source, "capacity", options);
        const auto second = separator.startSeparation(source, "capacity", options);
        const auto secondStatus = separator.getStatus(second);
        ok = secondStatus.getProperty("state", "").toString() == "error"
            && secondStatus.getProperty("message", "").toString().contains("already active");
        separator.cancel(first);
    }
    root.deleteRecursively();
    return ok || fail("concurrent stem start was not rejected");
}
} // namespace


static bool testChannelExtraction()
{
    // a stereo WAV: left = +0.5 DC-ish square, right = -0.25; the right extraction must carry the right side only
    const File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_channel_test_" + String(Random::getSystemRandom().nextInt(100000)));
    dir.createDirectory();
    const File stereo = dir.getChildFile("stereo.wav");
    {
        WavAudioFormat wav;
        std::unique_ptr<FileOutputStream> os(stereo.createOutputStream());
        std::unique_ptr<AudioFormatWriter> w(wav.createWriterFor(os.get(), 48000.0, 2, 16, {}, 0));
        if (w == nullptr) { std::cerr << "channel test: no writer\n"; return false; }
        os.release();
        AudioBuffer<float> buf(2, 4800);
        for (int i = 0; i < 4800; ++i) { buf.setSample(0, i, (i / 24) % 2 ? 0.5f : -0.5f); buf.setSample(1, i, -0.25f); }
        w->writeFromAudioSampleBuffer(buf, 0, 4800);
    }
    const File mono = dir.getChildFile("right.wav");
    String err;
    if (! NativeStemSeparator::writeChannelAsMonoWav(stereo, mono, 1, err)) { std::cerr << "channel test: " << err << "\n"; return false; }
    AudioFormatManager fm; fm.registerBasicFormats();
    std::unique_ptr<AudioFormatReader> r(fm.createReaderFor(mono));
    if (r == nullptr || r->numChannels != 1 || r->lengthInSamples != 4800) { std::cerr << "channel test: bad output\n"; return false; }
    AudioBuffer<float> out(1, 4800);
    r->read(&out, 0, 4800, 0, true, false);
    float maxDev = 0.0f;
    for (int i = 0; i < 4800; ++i) maxDev = jmax(maxDev, std::abs(out.getSample(0, i) + 0.25f));
    if (maxDev > 0.002f) { std::cerr << "channel test: right channel not preserved (max dev " << maxDev << ")\n"; return false; }
    // a mono input is passed through as-is
    const File monoIn = dir.getChildFile("mono_in.wav");
    {
        WavAudioFormat wav;
        std::unique_ptr<FileOutputStream> os(monoIn.createOutputStream());
        std::unique_ptr<AudioFormatWriter> w(wav.createWriterFor(os.get(), 44100.0, 1, 16, {}, 0));
        os.release();
        AudioBuffer<float> buf(1, 441); buf.clear(); buf.setSample(0, 100, 0.75f);
        w->writeFromAudioSampleBuffer(buf, 0, 441);
    }
    const File monoOut = dir.getChildFile("mono_out.wav");
    if (! NativeStemSeparator::writeChannelAsMonoWav(monoIn, monoOut, 1, err)) { std::cerr << "channel test (mono): " << err << "\n"; return false; }
    std::unique_ptr<AudioFormatReader> r2(fm.createReaderFor(monoOut));
    if (r2 == nullptr || r2->lengthInSamples != 441) { std::cerr << "channel test (mono): bad output\n"; return false; }
    dir.deleteRecursively();
    return true;
}

// GPU STEMS [0.52.2]: a whole job against a stand-in Demucs (a python package on PYTHONPATH that writes the four
// stems as copies of the source, logs the -d it was given, fails like a card without kernels for the devices in
// STRUKTURE_FAKE_DEMUCS_FAIL and exits 0 without stems for those in STRUKTURE_FAKE_DEMUCS_EMPTY, as a crash can read
// on macOS). Skipped when no Python 3 is on this machine.
static void setTestEnvironment(const char* name, const String& value)
{
#if JUCE_WINDOWS
    _putenv_s(name, value.toRawUTF8()); // "" removes it
#else
    if (value.isEmpty()) unsetenv(name); else setenv(name, value.toRawUTF8(), 1);
#endif
}

// the variables this test sets, put back as they were however it returns
struct ScopedTestEnvironment
{
    std::vector<std::pair<const char*, String>> saved;
    explicit ScopedTestEnvironment(std::initializer_list<const char*> names)
    {
        for (const auto* name : names)
        {
            const char* value = std::getenv(name);
            saved.emplace_back(name, value != nullptr ? String::fromUTF8(value) : String());
        }
    }
    ~ScopedTestEnvironment()
    {
        for (const auto& [name, value] : saved) setTestEnvironment(name, value);
    }
};

// the stand-in Demucs package (see above) in <pkgs>
static void writeFakeDemucs(const File& pkgs)
{
    pkgs.getChildFile("demucs").createDirectory();
    pkgs.getChildFile("torchcodec").createDirectory();
    pkgs.getChildFile("demucs").getChildFile("__init__.py").replaceWithText("__version__ = 'fake'\n");
    pkgs.getChildFile("torch.py").replaceWithText("__version__ = 'fake'\n");
    pkgs.getChildFile("torchaudio.py").replaceWithText("");
    pkgs.getChildFile("torchcodec").getChildFile("__init__.py").replaceWithText("");
    pkgs.getChildFile("torchcodec").getChildFile("decoders.py").replaceWithText("AudioDecoder = object\n");
    pkgs.getChildFile("demucs").getChildFile("__main__.py").replaceWithText(
        "import os, sys, wave\n"
        "a = sys.argv[1:]\n"
        "dev = a[a.index('-d') + 1] if '-d' in a else 'auto'\n"
        "with open(os.environ['STRUKTURE_FAKE_DEMUCS_LOG'], 'a') as f: f.write(dev + '\\n')\n"
        "if dev in os.environ.get('STRUKTURE_FAKE_DEMUCS_FAIL', '').split(','):\n"
        "    print('RuntimeError: CUDA error: no kernel image is available for execution on the device', file=sys.stderr)\n"
        "    sys.exit(1)\n"
        "if dev in os.environ.get('STRUKTURE_FAKE_DEMUCS_EMPTY', '').split(','):\n"
        "    sys.exit(0)\n"
        "out, model, src = a[a.index('-o') + 1], a[a.index('-n') + 1], a[-1]\n"
        "with wave.open(src, 'rb') as w: p = w.getparams(); frames = w.readframes(p.nframes)\n"
        "d = os.path.join(out, model, os.path.splitext(os.path.basename(src))[0])\n"
        "os.makedirs(d, exist_ok=True)\n"
        "for stem in ('vocals', 'drums', 'bass', 'other'):\n"
        "    with wave.open(os.path.join(d, stem + '.wav'), 'wb') as w: w.setparams(p); w.writeframes(frames)\n"
        "print('Separated tracks will be stored in', d)\n");
}

// one second of a stereo 220 Hz tone
static bool writeTestSong(const File& source)
{
    source.getParentDirectory().createDirectory();
    WavAudioFormat wav;
    std::unique_ptr<FileOutputStream> os(source.createOutputStream());
    std::unique_ptr<AudioFormatWriter> w(wav.createWriterFor(os.get(), 44100.0, 2, 16, {}, 0));
    if (w == nullptr) return false;
    os.release();
    AudioBuffer<float> buf(2, 44100);
    for (int i = 0; i < buf.getNumSamples(); ++i)
        for (int c = 0; c < 2; ++c)
            buf.setSample(c, i, 0.25f * std::sin(MathConstants<float>::twoPi * 220.0f * (float) i / 44100.0f));
    return w->writeFromAudioSampleBuffer(buf, 0, buf.getNumSamples());
}

#if JUCE_WINDOWS
static const String testPython = "python";
#else
static const String testPython = "python3";
#endif

// a whole separation of <source> into <outputDir> by the stand-in Demucs on PYTHONPATH, waited for
static void runFakeDemucsJob(const File& dir, const File& source, const File& outputDir, const String& device,
                             var& result, String& state, String& message)
{
    NativeStemSeparator separator(dir.getChildFile("spool"));
    var options(new DynamicObject());
    options.getDynamicObject()->setProperty("outputDir", outputDir.getFullPathName());
    options.getDynamicObject()->setProperty("pythonPath", testPython);
    options.getDynamicObject()->setProperty("allowModelDownload", true);
    options.getDynamicObject()->setProperty("device", device);
    const auto id = separator.startSeparation(source, "gpu", options);
    for (int i = 0; i < 1200; ++i) {
        const auto status = separator.getStatus(id);
        state = status.getProperty("state", "").toString();
        message = status.getProperty("message", "").toString();
        result = status.getProperty("result", var());
        if (state == "complete" || state == "error" || state == "cancelled" || state == "missing") return;
        Thread::sleep(50);
    }
    state = "timeout";
}

static bool testGpuFailureIsRedoneOnTheCpu()
{
    const ScopedTestEnvironment environment { "PYTHONPATH", "STRUKTURE_FAKE_DEMUCS_LOG", "STRUKTURE_FAKE_DEMUCS_FAIL", "STRUKTURE_FAKE_DEMUCS_EMPTY" };
    const File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_gpu_stems_" + Uuid().toString().substring(0, 8));
    const File pkgs = dir.getChildFile("pkgs");
    writeFakeDemucs(pkgs);
    const File source = dir.getChildFile("song.wav");
    if (! writeTestSong(source)) return fail("gpu stems test: no WAV writer");

    const File log = dir.getChildFile("devices.txt");
    setTestEnvironment("PYTHONPATH", pkgs.getFullPathName());
    setTestEnvironment("STRUKTURE_FAKE_DEMUCS_LOG", log.getFullPathName());

    const auto runJob = [&](const String& device, const String& failOn, var& result, String& state, String& message,
                            const String& emptyOn = {}) {
        setTestEnvironment("STRUKTURE_FAKE_DEMUCS_FAIL", failOn);
        setTestEnvironment("STRUKTURE_FAKE_DEMUCS_EMPTY", emptyOn);
        log.deleteFile();
        runFakeDemucsJob(dir, source, dir.getChildFile("stems"), device, result, state, message);
    };

    bool ok = true;
    var result;
    String state, message;
    runJob("cuda", "cuda", result, state, message);
    if (state == "error" && message.contains("Demucs is not available")) {
        std::cout << "testGpuFailureIsRedoneOnTheCpu skipped: no Python 3 here\n";
        dir.deleteRecursively();
        return true;
    }
    if (state != "complete")
        ok = fail("a failed GPU run must be redone on the CPU: " + state + " - " + message);
    else if (log.loadFileAsString().trim().replace("\r", "") != "cuda\ncpu")
        ok = fail("Demucs must run with -d cuda, then -d cpu; it ran with: " + log.loadFileAsString().trim());
    else if (result.getProperty("device", "").toString() != "cpu"
             || ! result.getProperty("gpuFailure", "").toString().contains("no kernel image"))
        ok = fail("the result must say the stems were made on the CPU after the GPU failed: "
                  + JSON::toString(result.getProperty("device", "")) + " / " + JSON::toString(result.getProperty("gpuFailure", "")));

    // a GPU that works runs once, and a CPU failure is not retried
    runJob("cuda", "", result, state, message);
    if (state != "complete" || log.loadFileAsString().trim() != "cuda"
        || result.getProperty("device", "").toString() != "cuda" || result.getProperty("gpuFailure", "").toString().isNotEmpty())
        ok = fail("a GPU run that works must run once on the GPU: " + state + " - " + message + " - " + log.loadFileAsString().trim());
    runJob("cpu", "cpu", result, state, message);
    if (state != "error" || log.loadFileAsString().trim() != "cpu" || ! message.contains("exited with code 1"))
        ok = fail("a CPU failure must end the job without a retry: " + state + " - " + message + " - " + log.loadFileAsString().trim());

    // a GPU run that ends "well" without stems (a crash read as exit 0) is redone on the CPU too
    runJob("mps", "", result, state, message, "mps");
    if (state != "complete" || log.loadFileAsString().trim().replace("\r", "") != "mps\ncpu"
        || result.getProperty("device", "").toString() != "cpu"
        || ! result.getProperty("gpuFailure", "").toString().contains("without writing stems"))
        ok = fail("a GPU run that wrote no stems must be redone on the CPU: " + state + " - " + message + " - " + log.loadFileAsString().trim());

    dir.deleteRecursively();
    return ok;
}

// A song folder named after a title with a character outside the Windows ANSI code page ("Paper Moons：" has U+FF1A,
// a full-width colon). Demucs prints the folder it writes into, and Python writes to a pipe in that code page unless it
// runs in UTF-8 mode, so the job died with a UnicodeEncodeError before any stem was kept.
static bool testSongFolderOutsideTheAnsiCodePage()
{
    const ScopedTestEnvironment environment { "PYTHONPATH", "PYTHONUTF8", "PYTHONIOENCODING", "STRUKTURE_FAKE_DEMUCS_LOG" };
    setTestEnvironment("PYTHONUTF8", "");
    setTestEnvironment("PYTHONIOENCODING", "");
    const File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture_unicode_stems_" + Uuid().toString().substring(0, 8));
    const File pkgs = dir.getChildFile("pkgs");
    writeFakeDemucs(pkgs);
    const File songFolder = dir.getChildFile(String::fromUTF8("Night Signal [from Paper Moons\xEF\xBC\x9A The Album]"));
    const File source = songFolder.getChildFile("song.wav");
    if (! writeTestSong(source)) return fail("unicode stems test: no WAV writer");
    setTestEnvironment("PYTHONPATH", pkgs.getFullPathName());
    setTestEnvironment("STRUKTURE_FAKE_DEMUCS_LOG", dir.getChildFile("devices.txt").getFullPathName());

    var result;
    String state, message;
    runFakeDemucsJob(dir, source, songFolder.getChildFile("Stems"), "cpu", result, state, message);
    bool ok = true;
    if (state == "error" && message.contains("Demucs is not available"))
        std::cout << "testSongFolderOutsideTheAnsiCodePage skipped: no Python 3 here\n";
    else if (state != "complete")
        ok = fail("a song folder with U+FF1A in its name must separate: " + state + " - " + message);
    dir.deleteRecursively();
    return ok;
}

// audio-separator (MDXNet) prints its paths too: the interpreter runs in UTF-8 mode before it loads the module
static bool testMdxRunsPythonInUtf8Mode(const NativeStemSeparator& separator)
{
    const auto args = separator.buildMdxArguments("python3", File("/tmp/strukture_test/song.wav"), File("/tmp/strukture_test/stems"),
                                                  File("/tmp/strukture_test/models/mdx"), "UVR-MDX-NET-Inst_HQ_3.onnx");
    const int utf8Flag = indexOfToken(args, "-X");
    if (utf8Flag < 0 || args[utf8Flag + 1] != "utf8" || utf8Flag > indexOfToken(args, "-m"))
        return fail("mdx args must start Python with '-X utf8' before '-m': " + args.joinIntoString(" "));
    return true;
}

// DeFormer: its arguments, and the whole job against a stand-in for strukture_deformer.py that writes the four stems and
// two parts of OTHER (each a copy of the source), or fails with the exit code in fail.txt, beside an install as INSTALL
// DEFORMER leaves it. Like the real one it puts gpu-run.json down first; it never takes it away, as a killed run would not.
static bool testDeformerJob(const NativeStemSeparator& separator)
{
    const File dir = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture deformer " + Uuid().toString().substring(0, 8));
    const File home = dir.getChildFile("deformer"), script = dir.getChildFile("strukture_deformer.py"), source = dir.getChildFile("song.wav");
    const auto args = separator.buildDeformerArguments("python3", script, home, "deformer-s", source, dir.getChildFile("out"));
    if (indexOfToken(args, "-X") != 1 || args[3] != script.getFullPathName() || args[args.size() - 1] != source.getFullPathName()
        || args[indexOfToken(args, "--home") + 1] != home.getFullPathName() || args[indexOfToken(args, "--model") + 1] != "deformer-s"
        || args[indexOfToken(args, "-o") + 1] != dir.getChildFile("out").getFullPathName())
        return fail("deformer arguments: " + args.joinIntoString(" "));
    if (args[indexOfToken(args, "--device") + 1] != "cuda")
        return fail("DeFormer runs on the NVIDIA GPU: " + args.joinIntoString(" "));

    const ScopedTestEnvironment environment { "PYTHONPATH", "STRUKTURE_FAKE_DEMUCS_LOG" };
    const File pkgs = dir.getChildFile("pkgs"), log = dir.getChildFile("devices.txt");
    writeFakeDemucs(pkgs);
    if (! writeTestSong(source)) return fail("deformer test: no WAV writer");
    setTestEnvironment("PYTHONPATH", pkgs.getFullPathName());
    setTestEnvironment("STRUKTURE_FAKE_DEMUCS_LOG", log.getFullPathName());
    script.replaceWithText(
        "import os, sys, wave\n"
        "a = sys.argv[1:]\n"
        "dev, out = a[a.index('--device') + 1], a[a.index('-o') + 1]\n"
        "with open(os.environ['STRUKTURE_FAKE_DEMUCS_LOG'], 'a') as f: f.write(dev + '\\n')\n"
        "home = a[a.index('--home') + 1]\n"
        "open(os.path.join(home, 'gpu-run.json'), 'w').close()\n"
        "bad = os.path.join(home, 'fail.txt')\n"
        "if os.path.exists(bad): print('ERROR: CUDA out of memory'); sys.exit(int(open(bad).read()))\n"
        "print('separating with DeFormer on the GPU: 50%')\n"
        "with wave.open(a[-1], 'rb') as w: p = w.getparams(); frames = w.readframes(p.nframes)\n"
        "for stem in ('vocals', 'drums', 'bass', 'other', 'e_guitar', 'piano'):\n"
        "    with wave.open(os.path.join(out, stem + '.wav'), 'wb') as w: w.setparams(p); w.writeframes(frames)\n");

    var result;
    String state, message;
    const auto run = [&](const String& device = "cuda") {
        log.deleteFile();
        NativeStemSeparator jobs(dir.getChildFile("spool"));
        var options(new DynamicObject());
        for (const auto& [key, value] : std::initializer_list<std::pair<const char*, String>> {
                 { "backend", "deformer" }, { "model", "deformer-m" }, { "device", device }, { "pythonPath", testPython },
                 { "outputDir", dir.getChildFile("stems").getFullPathName() }, { "trackDir", dir.getChildFile("track").getFullPathName() },
                 { "deformerHome", home.getFullPathName() }, { "deformerScript", script.getFullPathName() } })
            options.getDynamicObject()->setProperty(key, value);
        const auto id = jobs.startSeparation(source, "deformer", options);
        for (int i = 0; i < 1200; ++i) {
            const auto status = jobs.getStatus(id);
            state = status.getProperty("state", "").toString();
            message = status.getProperty("message", "").toString();
            result = status.getProperty("result", var());
            if (state == "complete" || state == "error" || state == "cancelled" || state == "missing") return;
            Thread::sleep(50);
        }
        state = "timeout";
    };

    bool ok = true;
    run();
    if (state != "error" || ! message.contains("INSTALL DEFORMER") || log.exists())
        ok = fail("without an install the job says how to get one: " + state + " - " + message);
    home.createDirectory();
    const File model = home.getChildFile("deformer_m.pt");
    model.replaceWithText("weights");
    home.getChildFile("deformer.json").replaceWithText("{\"version\": \"1.0.0\", \"models\": {\"deformer-m\": {\"file\": \"deformer_m.pt\", \"sha256\": \""
                                                       + strukture::helpers::NativeHelperJobService::sha256File(model) + "\"}}}");
    run();
    if (state == "error" && message.contains("stem engine DeFormer runs in")) {
        std::cout << "testDeformerJob skipped: no Python 3 here\n";
        dir.deleteRecursively();
        return ok;
    }
    const auto stems = result.getProperty("manifest", var()).getProperty("stems", var());
    StringArray names;
    if (stems.isArray()) for (const auto& stem : *stems.getArray()) names.add(stem.getProperty("stem", "").toString());
    names.sort(false);
    if (state != "complete" || names.joinIntoString(" ") != "bass drums e_guitar other piano vocals")
        ok = fail("a DeFormer job keeps the four and the parts of OTHER by name: " + state + " - " + message + " - " + names.joinIntoString(" "));
    else if (log.loadFileAsString().trim() != "cuda" || result.getProperty("device", "").toString() != "cuda"
             || result.getProperty("backend", "").toString() != "DeFormer" || result.getProperty("model", "").toString() != "deformer-m")
        ok = fail("a DeFormer job runs once, on the GPU, and says so: " + log.loadFileAsString());

    const File standing = home.getChildFile("gpu-run.json"), bad = home.getChildFile("fail.txt");
    if (standing.exists()) ok = fail("gpu-run.json goes when the run is over and the computer is still up");
    bad.replaceWithText("1");
    run();
    if (state != "error" || ! message.contains("out of memory") || log.loadFileAsString().trim() != "cuda" || standing.exists())
        ok = fail("a DeFormer run that fails on the GPU ends there, with the reason: " + state + " - " + message + " - " + log.loadFileAsString());
    bad.replaceWithText("8");
    run();
    if (state != "error" || ! standing.exists())
        ok = fail("a run refused because the last one took the computer down leaves gpu-run.json: " + state + " - " + message);
    bad.deleteFile();
    for (const String device : { "cpu", "mps", "" }) {
        run(device);
        if (state != "error" || ! message.contains("NVIDIA GPU") || log.exists())
            ok = fail("DeFormer is not run without an NVIDIA GPU (\"" + device + "\"): " + state + " - " + message);
    }

    model.replaceWithText("other weights");
    run();
    if (state != "error" || ! message.contains("REINSTALL DEFORMER") || log.exists())
        ok = fail("a damaged model is not run: " + state + " - " + message);
    dir.deleteRecursively();
    return ok;
}

int main()
{
    NativeStemSeparator separator;
    bool ok = true;
    ok = testDemucsArguments(separator) && ok;
    ok = testDemucsTwoStemArguments(separator) && ok;
    ok = testDemucsDeviceArguments(separator) && ok;
    ok = testStemsProbeLine() && ok;
    ok = testDemucsSixStemModel(separator) && ok;
    ok = testDemucsPinnedLocalRepository(separator) && ok;
    ok = testDemucsLocalModelKey() && ok;
    ok = testStagedSourceIdentityGuard() && ok;
    ok = testMdxArguments(separator) && ok;
    ok = testCommandQuoting(separator) && ok;
    ok = testProcessProgressParsing() && ok;
    ok = testProcessOutputComesInWholeLines() && ok;
    ok = testConcurrentStartsAreRejected() && ok;
    ok = testChannelExtraction() && ok;
    ok = testGpuFailureIsRedoneOnTheCpu() && ok;
    ok = testSongFolderOutsideTheAnsiCodePage() && ok;
    ok = testMdxRunsPythonInUtf8Mode(separator) && ok;
    ok = testDeformerJob(separator) && ok;

    if (! ok)
    {
        std::cerr << "test_native_stem_separator FAILED\n";
        return 1;
    }
    std::cout << "test_native_stem_separator passed\n";
    return 0;
}
