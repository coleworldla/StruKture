#include "NativeAudioTransport.h"

#include "AudioFormatSupport.h"

#include <algorithm>
#include <cmath>

using namespace juce;

namespace strukture {
namespace {
DynamicObject::Ptr makeObject(std::initializer_list<std::pair<Identifier, var>> values) {
    auto object = new DynamicObject();
    for (const auto& [name, value] : values)
        object->setProperty(name, value);
    return object;
}

double finiteNumber(const DynamicObject& object, const Identifier& name, double fallback) {
    if (!object.hasProperty(name)) return fallback;
    const auto value = static_cast<double>(object.getProperty(name));
    return std::isfinite(value) ? value : fallback;
}

String outputDeviceId(const String& type, const String& name) {
    return "native:" + type + "::" + name;
}
} // namespace

NativeAudioTransport::NativeAudioTransport() {
    audio::registerSupportedAudioFormats(formatManager);
}

NativeAudioTransport::~NativeAudioTransport() {
    stopTimer();
    transportSource.stop();
    transportSource.setSource(nullptr);
    readerSource.reset();
    if (callbackAttached)
        deviceManager.removeAudioCallback(&sourcePlayer);
    sourcePlayer.setSource(nullptr);
    deviceManager.closeAudioDevice();
}

bool NativeAudioTransport::ensureOutputDevice(String& error) {
    if (outputDeviceReady && deviceManager.getCurrentAudioDevice() != nullptr)
        return true;

    const String openError = deviceManager.initialise(0, 2, nullptr, true);
    if (openError.isNotEmpty() || deviceManager.getCurrentAudioDevice() == nullptr) {
        error = openError.isNotEmpty() ? openError : String("No native audio output device is available");
        std::lock_guard<std::mutex> lock(stateMutex);
        outputDeviceReady = false;
        lastError = error;
        return false;
    }

    if (!callbackAttached) {
        sourcePlayer.setSource(&transportSource);
        deviceManager.addAudioCallback(&sourcePlayer);
        callbackAttached = true;
    }

    {
        std::lock_guard<std::mutex> lock(stateMutex);
        outputDeviceReady = true;
        lastError.clear();
    }
    return true;
}

var NativeAudioTransport::loadFile(const File& file) {
    if (!file.existsAsFile()) {
        std::lock_guard<std::mutex> lock(stateMutex);
        lastError = "Audio file not found";
        return var(makeObject({
            {"ok", false},
            {"error", lastError},
            {"sourcePath", file.getFullPathName()},
        }).get());
    }

    auto reader = audio::createReaderFor(formatManager, file);
    if (!reader || reader->sampleRate <= 0.0 || reader->lengthInSamples <= 0) {
        std::lock_guard<std::mutex> lock(stateMutex);
        lastError = "Unsupported or empty audio file";
        return var(makeObject({
            {"ok", false},
            {"error", lastError},
            {"sourcePath", file.getFullPathName()},
        }).get());
    }

    const double sampleRate = reader->sampleRate;
    const double duration = static_cast<double>(reader->lengthInSamples) / sampleRate;
    const int channels = static_cast<int>(reader->numChannels);
    auto nextSource = std::make_unique<AudioFormatReaderSource>(reader.release(), true);

    transportSource.stop();
    transportSource.setSource(nullptr);
    readerSource.reset();
    readerSource = std::move(nextSource);
    transportSource.setSource(readerSource.get(), 0, nullptr, sampleRate);
    transportSource.setPosition(0.0);

    {
        std::lock_guard<std::mutex> lock(stateMutex);
        sourceFile = file;
        sourceDurationSec = duration;
        sourceSampleRate = sampleRate;
        sourceChannels = channels;
        lastError.clear();
    }

    startTimerHz(20);
    return snapshot();
}

void NativeAudioTransport::unload() {
    transportSource.stop();
    transportSource.setSource(nullptr);
    readerSource.reset();
    std::lock_guard<std::mutex> lock(stateMutex);
    sourceFile = File{};
    sourceDurationSec = 0.0;
    sourceSampleRate = 0.0;
    sourceChannels = 0;
    lastError.clear();
}

var NativeAudioTransport::listOutputDevices() {
    Array<var> devices;
    const String currentType = deviceManager.getCurrentAudioDeviceType();
    String currentName;
    if (auto* current = deviceManager.getCurrentAudioDevice())
        currentName = current->getName();

    for (auto* type : deviceManager.getAvailableDeviceTypes()) {
        if (type == nullptr) continue;
        type->scanForDevices();
        const auto names = type->getDeviceNames(false);
        const int defaultIndex = type->getDefaultDeviceIndex(false);
        for (int index = 0; index < names.size(); ++index) {
            const auto& name = names[index];
            auto device = new DynamicObject();
            device->setProperty("id", outputDeviceId(type->getTypeName(), name));
            device->setProperty("name", name);
            device->setProperty("label", name);
            device->setProperty("type", type->getTypeName());
            device->setProperty("isDefault", index == defaultIndex);
            device->setProperty("isCurrent",
                                type->getTypeName() == currentType && name == currentName);
            devices.add(var(device));
        }
    }

    return var(makeObject({
        {"ok", true},
        {"devices", devices},
        {"currentId", currentName.isNotEmpty() ? outputDeviceId(currentType, currentName) : String()},
        {"currentName", currentName},
        {"currentType", currentType},
    }).get());
}

var NativeAudioTransport::setOutputDevice(const String& requestedType,
                                          const String& requestedName) {
    String error;

    if (requestedName.isEmpty()) {
        error = deviceManager.initialiseWithDefaultDevices(0, 2);
    } else {
        if (!ensureOutputDevice(error))
            return var(makeObject({{"ok", false}, {"error", error}}).get());

        AudioIODeviceType* matchedType = nullptr;
        String matchedTypeName;
        for (auto* type : deviceManager.getAvailableDeviceTypes()) {
            if (type == nullptr) continue;
            if (requestedType.isNotEmpty() && type->getTypeName() != requestedType) continue;
            type->scanForDevices();
            if (type->getDeviceNames(false).contains(requestedName)) {
                matchedType = type;
                matchedTypeName = type->getTypeName();
                break;
            }
        }

        if (matchedType == nullptr) {
            error = "Native audio output is no longer available: " + requestedName;
        } else {
            if (deviceManager.getCurrentAudioDeviceType() != matchedTypeName)
                deviceManager.setCurrentAudioDeviceType(matchedTypeName, true);

            auto setup = deviceManager.getAudioDeviceSetup();
            setup.inputDeviceName.clear();
            setup.outputDeviceName = requestedName;
            setup.useDefaultInputChannels = false;
            setup.inputChannels.clear();
            setup.useDefaultOutputChannels = true;
            error = deviceManager.setAudioDeviceSetup(setup, true);
        }
    }

    const bool ready = error.isEmpty() && deviceManager.getCurrentAudioDevice() != nullptr;
    const String resolvedError = ready ? String() : (error.isNotEmpty()
        ? error
        : String("No native audio output device is available"));
    {
        std::lock_guard<std::mutex> lock(stateMutex);
        outputDeviceReady = ready;
        lastError = resolvedError;
    }

    if (ready && !callbackAttached) {
        sourcePlayer.setSource(&transportSource);
        deviceManager.addAudioCallback(&sourcePlayer);
        callbackAttached = true;
    }

    if (!ready)
        return var(makeObject({{"ok", false}, {"error", resolvedError}}).get());

    auto result = snapshot();
    if (auto* object = result.getDynamicObject()) {
        object->setProperty("ok", true);
        object->setProperty("deviceType", deviceManager.getCurrentAudioDeviceType());
        if (auto* current = deviceManager.getCurrentAudioDevice())
            object->setProperty("deviceName", current->getName());
    }
    return result;
}

var NativeAudioTransport::control(const var& command) {
    const auto* object = command.getDynamicObject();
    if (object == nullptr) {
        std::lock_guard<std::mutex> lock(stateMutex);
        lastError = "Native audio command must be an object";
        return var(makeObject({{"ok", false}, {"error", lastError}}).get());
    }

    const String action = object->getProperty("action").toString().trim().toLowerCase();
    if (action == "play") {
        String error;
        if (!readerSource) {
            std::lock_guard<std::mutex> lock(stateMutex);
            lastError = "No native audio file is loaded";
            return var(makeObject({{"ok", false}, {"error", lastError}}).get());
        }
        if (!ensureOutputDevice(error))
            return var(makeObject({{"ok", false}, {"error", error}}).get());
        if (object->hasProperty("seconds")) {
            const double duration = transportSource.getLengthInSeconds();
            transportSource.setPosition(std::clamp(finiteNumber(*object, "seconds", transportSource.getCurrentPosition()), 0.0, duration));
        }
        transportSource.start();
    } else if (action == "pause") {
        transportSource.stop();
    } else if (action == "stop") {
        transportSource.stop();
        transportSource.setPosition(0.0);
    } else if (action == "seek") {
        if (readerSource) {
            const double duration = transportSource.getLengthInSeconds();
            transportSource.setPosition(std::clamp(finiteNumber(*object, "seconds", 0.0), 0.0, duration));
        }
    } else if (action == "gain") {
        transportSource.setGain(static_cast<float>(std::clamp(finiteNumber(*object, "gain", 1.0), 0.0, 2.0)));
    } else if (action == "list_output_devices") {
        return listOutputDevices();
    } else if (action == "set_output_device") {
        return setOutputDevice(object->getProperty("deviceType").toString(),
                               object->getProperty("deviceName").toString());
    } else if (action == "unload") {
        unload();
    } else {
        std::lock_guard<std::mutex> lock(stateMutex);
        lastError = "Unknown native audio action";
        return var(makeObject({{"ok", false}, {"error", lastError}}).get());
    }

    return snapshot();
}

var NativeAudioTransport::snapshot() const {
    File file;
    String error;
    double duration = 0.0;
    double sampleRate = 0.0;
    int channels = 0;
    bool deviceReady = false;
    {
        std::lock_guard<std::mutex> lock(stateMutex);
        file = sourceFile;
        error = lastError;
        duration = sourceDurationSec;
        sampleRate = sourceSampleRate;
        channels = sourceChannels;
        deviceReady = outputDeviceReady;
    }

    const bool loaded = file.existsAsFile() && readerSource != nullptr;
    const bool playing = loaded && transportSource.isPlaying();
    const double seconds = loaded
        ? std::clamp(transportSource.getCurrentPosition(), 0.0, std::max(0.0, duration))
        : 0.0;
    String deviceName;
    if (auto* device = deviceManager.getCurrentAudioDevice())
        deviceName = device->getName();

    return var(makeObject({
        {"ok", error.isEmpty()},
        {"available", true},
        {"loaded", loaded},
        {"playing", playing},
        {"ended", loaded && !playing && duration > 0.0 && seconds >= duration - 0.01},
        {"sourcePath", file.getFullPathName()},
        {"filename", file.getFileName()},
        {"seconds", seconds},
        {"durationSec", duration},
        {"sampleRate", sampleRate},
        {"channels", channels},
        {"gain", transportSource.getGain()},
        {"deviceReady", deviceReady},
        {"deviceName", deviceName},
        {"error", error},
    }).get());
}

void NativeAudioTransport::setSnapshotEmitter(SnapshotEmitter emitter) {
    std::lock_guard<std::mutex> lock(stateMutex);
    snapshotEmitter = std::move(emitter);
}

void NativeAudioTransport::timerCallback() {
    SnapshotEmitter emitter;
    {
        std::lock_guard<std::mutex> lock(stateMutex);
        emitter = snapshotEmitter;
    }
    if (emitter && readerSource)
        emitter(snapshot());
}

} // namespace strukture
