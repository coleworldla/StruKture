#include "timecode/ArtnetTimecodeService.h"

#include <algorithm>
#include <array>
#include <cstdlib>
#include <cstdio>

using namespace juce;

namespace strukture::timecode {

ArtnetTimecodeService::ArtnetTimecodeService()
    : Thread("StruKture Art-Net Timecode") {
    runtime.settings = currentSettings;
}

ArtnetTimecodeService::~ArtnetTimecodeService() { stop(); }

double ArtnetTimecodeService::partsToSeconds(const TimecodeParts& parts) {
    char buf[16] {};
    std::snprintf(buf, sizeof(buf), "%02d:%02d:%02d:%02d",
                  std::clamp(parts.hours, 0, 23),
                  std::clamp(parts.minutes, 0, 59),
                  std::clamp(parts.seconds, 0, 59),
                  std::clamp(parts.frames, 0, 99));
    return tcToSec(buf, parts.rate);
}

void ArtnetTimecodeService::configure(const Settings& settings,
                                      bool needsInput,
                                      bool needsOutput) {
    bool shouldRestart = false;
    {
        std::lock_guard<std::mutex> lock(mutex);
        shouldRestart = currentSettings.inputPort != settings.inputPort
            || needsInput != isThreadRunning()
            || needsInput != inputRequired;
        currentSettings = settings;
        runtime.settings = currentSettings;
        inputRequired = needsInput;
        outputRequired = needsOutput;
        runtime.outputState = needsOutput ? "online" : "offline";
        runtime.outputError = {};
        if (shouldRestart && inputSocket)
            inputSocket->shutdown();
        if (!needsInput && !shouldRestart)
            runtime.inputState = "offline";
    }

    if (shouldRestart) {
        signalThreadShouldExit();
        stopThread(-1);
        {
            std::lock_guard<std::mutex> lock(mutex);
            inputSocket.reset();
            restartInputLocked(needsInput);
        }
        return;
    }

    std::lock_guard<std::mutex> lock(mutex);
    if (needsInput && inputSocket)
        runtime.inputState = "online";
}

void ArtnetTimecodeService::stop() {
    signalThreadShouldExit();
    {
        std::lock_guard<std::mutex> lock(mutex);
        if (inputSocket) inputSocket->shutdown();
    }
    stopThread(-1);
    std::lock_guard<std::mutex> lock(mutex);
    inputSocket.reset();
    runtime.inputState = "offline";
    runtime.outputState = "offline";
}

void ArtnetTimecodeService::restartInputLocked(bool required) {
    if (inputSocket) inputSocket->shutdown();
    inputSocket.reset();
    runtime.inputError = {};

    if (!required) {
        runtime.inputState = "offline";
        return;
    }

    inputSocket = std::make_unique<DatagramSocket>(currentSettings.broadcast);
    if (!inputSocket->bindToPort(std::max(1, currentSettings.inputPort))) {
        runtime.inputState = "error";
        runtime.inputError = "Could not bind Art-Net input port " + String(currentSettings.inputPort);
        inputSocket.reset();
        return;
    }

    runtime.inputState = "online";
    startThread(Priority::normal);
}

std::optional<ArtnetTimecodeService::Frame> ArtnetTimecodeService::latestFrame() const {
    std::lock_guard<std::mutex> lock(mutex);
    return latest;
}

ArtnetTimecodeService::Status ArtnetTimecodeService::status() const {
    std::lock_guard<std::mutex> lock(mutex);
    return runtime;
}

bool ArtnetTimecodeService::sendTimecode(double seconds, SmpteRate rate) {
    TimecodeParts parts;
    parts.rate = rate;
    const auto tc = secToTC(seconds, rate);
    if (tc.size() >= 11) {
        parts.hours = std::atoi(tc.substr(0, 2).c_str());
        parts.minutes = std::atoi(tc.substr(3, 2).c_str());
        parts.seconds = std::atoi(tc.substr(6, 2).c_str());
        parts.frames = std::atoi(tc.substr(9, 2).c_str());
    }

    std::lock_guard<std::mutex> lock(mutex);
    return writePacketLocked(encodeArtNetTimeCode(parts), false);
}

bool ArtnetTimecodeService::sendTrigger(uint8_t key, uint8_t subKey, const String& payload) {
    std::lock_guard<std::mutex> lock(mutex);
    return writePacketLocked(encodeArtNetTrigger(key, subKey, payload.toStdString()), true);
}

bool ArtnetTimecodeService::writePacketLocked(const std::vector<uint8_t>& packet, bool trigger) {
    runtime.outputError = {};
    if (!outputRequired) {
        runtime.outputState = "offline";
        runtime.outputError = "Art-Net output is disabled";
        return false;
    }

    // on the engines' clock, with their lock held: never a socket call that looks a name up
    String why;
    const auto address = outputHosts.addressOf(currentSettings.outputHost, &why);
    if (address.isEmpty()) {
        runtime.outputState = "error";
        runtime.outputError = "Art-Net output: " + why;
        return false;
    }

    const int written = outputSocket.write(address,
                                           std::max(1, currentSettings.outputPort),
                                           packet.data(),
                                           static_cast<int>(packet.size()));
    if (written == static_cast<int>(packet.size())) {
        const double now = Time::getMillisecondCounterHiRes();
        runtime.outputState = "online";
        runtime.lastOutputAtMs = now;
        if (trigger) {
            ++runtime.triggerSentCount;
            runtime.lastTriggerAtMs = now;
        } else {
            ++runtime.outputSentCount;
        }
        return true;
    }

    runtime.outputState = "error";
    runtime.outputError = "Art-Net UDP send failed";
    return false;
}

bool ArtnetTimecodeService::injectPacket(const uint8_t* data, size_t size, double receivedAtMs,
                                         const String& senderHost, int senderPort) {
    const auto parts = decodeArtNetTimeCode(data, size);
    if (!parts) return false;

    std::lock_guard<std::mutex> lock(mutex);
    Frame frame;
    frame.parts = *parts;
    frame.seconds = partsToSeconds(*parts);
    frame.receivedAtMs = receivedAtMs;
    frame.packetCount = ++runtime.inputPacketCount;
    frame.senderHost = senderHost;
    frame.senderPort = senderPort;
    latest = frame;
    runtime.lastInputAtMs = receivedAtMs;
    runtime.lastSenderHost = senderHost;
    runtime.lastSenderPort = senderPort;
    runtime.lastSenderAtMs = receivedAtMs;
    runtime.inputState = "online";
    runtime.inputError = {};
    return true;
}

void ArtnetTimecodeService::run() {
    std::array<uint8_t, 512> buffer {};
    while (!threadShouldExit()) {
        DatagramSocket* socket = nullptr;
        {
            std::lock_guard<std::mutex> lock(mutex);
            socket = inputSocket.get();
        }

        if (!socket) {
            wait(100);
            continue;
        }

        const int ready = socket->waitUntilReady(true, 120);
        if (threadShouldExit()) break;
        if (ready <= 0) continue;

        String senderHost;
        int senderPort = 0;
        const int bytes = socket->read(buffer.data(), static_cast<int>(buffer.size()), false, senderHost, senderPort);
        if (bytes <= 0) continue;
        injectPacket(buffer.data(), static_cast<size_t>(bytes), Time::getMillisecondCounterHiRes(), senderHost, senderPort);
    }
}

} // namespace strukture::timecode
