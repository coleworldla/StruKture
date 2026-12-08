#include "NativeSystemAudioCapture.h"

#import <CoreAudio/AudioHardwareTapping.h>
#import <CoreAudio/CATapDescription.h>
#import <CoreAudio/CoreAudio.h>
#import <Foundation/Foundation.h>

#include <algorithm>
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace strukture::audio
{
namespace
{
constexpr AudioObjectPropertyElement mainElement = kAudioObjectPropertyElementMain;
constexpr const char* minimumVersionError =
    "Native system-audio capture requires macOS 14.2 or later";

bool processTapsAreAvailable() noexcept
{
    if (@available(macOS 14.2, *))
        return true;

    return false;
}

AudioObjectPropertyAddress propertyAddress(AudioObjectPropertySelector selector,
                                           AudioObjectPropertyScope scope =
                                               kAudioObjectPropertyScopeGlobal) noexcept
{
    return { selector, scope, mainElement };
}

std::string osStatusText(OSStatus status)
{
    const auto code = static_cast<std::uint32_t>(status);
    char fourcc[5] = {
        static_cast<char>((code >> 24U) & 0xffU),
        static_cast<char>((code >> 16U) & 0xffU),
        static_cast<char>((code >> 8U) & 0xffU),
        static_cast<char>(code & 0xffU),
        '\0'
    };

    bool printable = true;
    for (int index = 0; index < 4; ++index)
    {
        const auto character = static_cast<unsigned char>(fourcc[index]);
        printable = printable && character >= 0x20U && character <= 0x7eU;
    }

    if (printable)
        return std::string("'") + fourcc + "'";

    return std::to_string(static_cast<long long>(status));
}

std::string statusFailure(const char* operation, OSStatus status)
{
    return std::string(operation) + " failed (OSStatus " + osStatusText(status) + ")";
}

template <typename Value>
OSStatus getProperty(AudioObjectID object,
                     AudioObjectPropertySelector selector,
                     AudioObjectPropertyScope scope,
                     Value& value) noexcept
{
    auto address = propertyAddress(selector, scope);
    UInt32 size = static_cast<UInt32>(sizeof(Value));
    return AudioObjectGetPropertyData(object, &address, 0, nullptr, &size, &value);
}

std::string cfStringToUtf8(CFStringRef value)
{
    if (value == nullptr)
        return {};

    const auto length = CFStringGetLength(value);
    const auto capacity = CFStringGetMaximumSizeForEncoding(length, kCFStringEncodingUTF8) + 1;
    if (capacity <= 1)
        return {};

    std::vector<char> storage(static_cast<std::size_t>(capacity), '\0');
    if (!CFStringGetCString(value,
                            storage.data(),
                            capacity,
                            kCFStringEncodingUTF8))
        return {};

    return storage.data();
}

std::string getStringProperty(AudioObjectID object,
                              AudioObjectPropertySelector selector,
                              AudioObjectPropertyScope scope,
                              OSStatus& status)
{
    CFStringRef value = nullptr;
    status = getProperty(object, selector, scope, value);
    if (status != noErr || value == nullptr)
        return {};

    auto result = cfStringToUtf8(value);
    CFRelease(value);
    return result;
}

UInt32 outputChannelCount(AudioObjectID device, OSStatus& status)
{
    auto address = propertyAddress(kAudioDevicePropertyStreamConfiguration,
                                   kAudioObjectPropertyScopeOutput);
    UInt32 size = 0;
    status = AudioObjectGetPropertyDataSize(device, &address, 0, nullptr, &size);
    if (status != noErr || size < offsetof(AudioBufferList, mBuffers))
        return 0;

    std::vector<std::uint8_t> storage(size, 0);
    auto* buffers = reinterpret_cast<AudioBufferList*>(storage.data());
    status = AudioObjectGetPropertyData(device, &address, 0, nullptr, &size, buffers);
    if (status != noErr)
        return 0;

    UInt32 channels = 0;
    for (UInt32 index = 0; index < buffers->mNumberBuffers; ++index)
        channels += buffers->mBuffers[index].mNumberChannels;
    return channels;
}

struct EndpointRecord
{
    AudioObjectID objectId = kAudioObjectUnknown;
    NativeSystemAudioEndpoint endpoint;
};

std::vector<EndpointRecord> enumerateOutputEndpoints(std::string& error)
{
    std::vector<EndpointRecord> result;

    auto devicesAddress = propertyAddress(kAudioHardwarePropertyDevices);
    UInt32 devicesSize = 0;
    auto status = AudioObjectGetPropertyDataSize(kAudioObjectSystemObject,
                                                 &devicesAddress,
                                                 0,
                                                 nullptr,
                                                 &devicesSize);
    if (status != noErr)
    {
        error = statusFailure("Enumerating Core Audio devices", status);
        return result;
    }

    if (devicesSize == 0 || devicesSize % sizeof(AudioObjectID) != 0)
    {
        error = "Core Audio returned an invalid output-device list";
        return result;
    }

    std::vector<AudioObjectID> devices(devicesSize / sizeof(AudioObjectID),
                                       kAudioObjectUnknown);
    status = AudioObjectGetPropertyData(kAudioObjectSystemObject,
                                        &devicesAddress,
                                        0,
                                        nullptr,
                                        &devicesSize,
                                        devices.data());
    if (status != noErr)
    {
        error = statusFailure("Reading Core Audio devices", status);
        return result;
    }

    AudioObjectID defaultOutput = kAudioObjectUnknown;
    (void)getProperty(kAudioObjectSystemObject,
                      kAudioHardwarePropertyDefaultOutputDevice,
                      kAudioObjectPropertyScopeGlobal,
                      defaultOutput);

    for (const auto device : devices)
    {
        UInt32 alive = 1;
        status = getProperty(device,
                             kAudioDevicePropertyDeviceIsAlive,
                             kAudioObjectPropertyScopeGlobal,
                             alive);
        if (status == noErr && alive == 0)
            continue;

        OSStatus channelStatus = noErr;
        if (outputChannelCount(device, channelStatus) == 0)
            continue;

        OSStatus uidStatus = noErr;
        auto uid = getStringProperty(device,
                                     kAudioDevicePropertyDeviceUID,
                                     kAudioObjectPropertyScopeGlobal,
                                     uidStatus);
        if (uidStatus != noErr || uid.empty())
            continue;

        OSStatus nameStatus = noErr;
        auto name = getStringProperty(device,
                                      kAudioObjectPropertyName,
                                      kAudioObjectPropertyScopeGlobal,
                                      nameStatus);
        if (nameStatus != noErr || name.empty())
            name = uid;

        EndpointRecord record;
        record.objectId = device;
        record.endpoint.id = std::move(uid);
        record.endpoint.name = std::move(name);
        record.endpoint.isDefault = device == defaultOutput;
        result.push_back(std::move(record));
    }

    std::sort(result.begin(), result.end(), [](const auto& left, const auto& right) {
        if (left.endpoint.isDefault != right.endpoint.isDefault)
            return left.endpoint.isDefault;
        if (left.endpoint.name != right.endpoint.name)
            return left.endpoint.name < right.endpoint.name;
        return left.endpoint.id < right.endpoint.id;
    });

    if (result.empty())
        error = "Core Audio found no active output devices";
    else
        error.clear();
    return result;
}

enum class PermissionState : std::uint8_t
{
    unknownUntilStart,
    requested,
    granted,
    denied
};

const char* permissionText(PermissionState state) noexcept
{
    switch (state)
    {
        case PermissionState::unknownUntilStart: return "unknown_until_start";
        case PermissionState::requested: return "requested";
        case PermissionState::granted: return "granted";
        case PermissionState::denied: return "denied";
    }

    return "unknown_until_start";
}

class NativeSystemAudioCaptureMac final : public NativeSystemAudioCapture
{
public:
    NativeSystemAudioCaptureMac()
    {
        info_.backend = backendId();
        info_.permission = permissionText(PermissionState::unknownUntilStart);
    }

    ~NativeSystemAudioCaptureMac() override
    {
        stop();
    }

    std::string backendId() const override
    {
        return "macos_coreaudio_tap";
    }

    std::vector<NativeSystemAudioEndpoint> listEndpoints() override
    {
        if (!processTapsAreAvailable())
        {
            setError(minimumVersionError);
            return {};
        }

        std::string error;
        const auto records = enumerateOutputEndpoints(error);
        if (!error.empty())
            setError(error);

        std::vector<NativeSystemAudioEndpoint> endpoints;
        endpoints.reserve(records.size());
        for (const auto& record : records)
            endpoints.push_back(record.endpoint);
        return endpoints;
    }

    NativeSystemAudioResult open(const std::string& endpointId,
                                 AudioCallback callback,
                                 void* callbackContext) override
    {
        std::lock_guard<std::mutex> lifecycleLock(lifecycleMutex_);
        teardownLocked();
        resetForOpen();

        if (!processTapsAreAvailable())
            return failOpen(minimumVersionError);
        if (callback == nullptr)
            return failOpen("Native system-audio capture requires a non-null callback");

        std::string enumerationError;
        const auto endpoints = enumerateOutputEndpoints(enumerationError);
        if (!enumerationError.empty())
            return failOpen(enumerationError);

        const EndpointRecord* selected = nullptr;
        if (endpointId.empty())
        {
            const auto found = std::find_if(endpoints.begin(), endpoints.end(), [](const auto& item) {
                return item.endpoint.isDefault;
            });
            if (found != endpoints.end())
                selected = &*found;
        }
        else
        {
            const auto found = std::find_if(endpoints.begin(), endpoints.end(), [&](const auto& item) {
                return item.endpoint.id == endpointId;
            });
            if (found != endpoints.end())
                selected = &*found;
        }

        if (selected == nullptr)
        {
            if (endpointId.empty())
                return failOpen("Core Audio has no active default output device");
            return failOpen("Core Audio output endpoint is unavailable: " + endpointId);
        }

        {
            std::lock_guard<std::mutex> infoLock(infoMutex_);
            info_.endpointId = selected->endpoint.id;
            info_.endpointName = selected->endpoint.name;
        }

        callback_.store(callback, std::memory_order_release);
        callbackContext_.store(callbackContext, std::memory_order_release);

        std::string graphError;
        if (@available(macOS 14.2, *))
            graphError = createGraphLocked(selected->endpoint);
        else
            graphError = minimumVersionError;

        if (!graphError.empty())
            return failOpen(graphError);

        configured_ = true;
        return NativeSystemAudioResult::success();
    }

    NativeSystemAudioResult start() override
    {
        std::lock_guard<std::mutex> lifecycleLock(lifecycleMutex_);
        if (!configured_ || aggregateDeviceId_ == kAudioObjectUnknown || ioProcId_ == nullptr)
        {
            const std::string error = "Native system-audio capture must be opened before start";
            setError(error);
            return NativeSystemAudioResult::failure(error);
        }

        if (ioStarted_)
            return NativeSystemAudioResult::success();

        // Core Audio exposes no separate authorization preflight for process taps.
        // The system requests access when IO first starts on the tap aggregate.
        permission_.store(PermissionState::requested, std::memory_order_release);
        acceptingCallbacks_.store(true, std::memory_order_release);
        active_.store(true, std::memory_order_release);
        clearError();

        const auto status = AudioDeviceStart(aggregateDeviceId_, ioProcId_);
        if (status != noErr)
        {
            acceptingCallbacks_.store(false, std::memory_order_release);
            active_.store(false, std::memory_order_release);
            waitForCallbacks();
            if (status == kAudioDevicePermissionsError)
                permission_.store(PermissionState::denied, std::memory_order_release);
            const auto error = statusFailure("Starting the Core Audio tap aggregate", status);
            setError(error);
            return NativeSystemAudioResult::failure(error);
        }

        ioStarted_ = true;
        return NativeSystemAudioResult::success();
    }

    void stop() noexcept override
    {
        try
        {
            std::lock_guard<std::mutex> lifecycleLock(lifecycleMutex_);
            teardownLocked();
        }
        catch (...)
        {
            acceptingCallbacks_.store(false, std::memory_order_release);
            active_.store(false, std::memory_order_release);
        }
    }

    NativeSystemAudioStreamInfo streamInfo() const override
    {
        NativeSystemAudioStreamInfo snapshot;
        {
            std::lock_guard<std::mutex> infoLock(infoMutex_);
            snapshot = info_;
        }

        snapshot.permission = permissionText(permission_.load(std::memory_order_acquire));
        snapshot.active = active_.load(std::memory_order_acquire);
        snapshot.callbacks = callbackCount_.load(std::memory_order_relaxed);
        snapshot.framesCaptured = framesCaptured_.load(std::memory_order_relaxed);

        if (snapshot.error.empty() && bufferOverflow_.load(std::memory_order_relaxed))
            snapshot.error = "Core Audio delivered more frames than the preallocated capture buffer";
        if (snapshot.error.empty() && unsupportedLayout_.load(std::memory_order_relaxed))
            snapshot.error = "Core Audio delivered an unsupported buffer layout";
        if (snapshot.error.empty() && callbackThrew_.load(std::memory_order_relaxed))
            snapshot.error = "The native system-audio consumer callback threw an exception";
        return snapshot;
    }

private:
    static OSStatus ioProc(AudioObjectID,
                           const AudioTimeStamp*,
                           const AudioBufferList* inputData,
                           const AudioTimeStamp*,
                           AudioBufferList*,
                           const AudioTimeStamp*,
                           void* context) noexcept
    {
        auto* self = static_cast<NativeSystemAudioCaptureMac*>(context);
        if (self == nullptr)
            return noErr;

        self->callbacksInFlight_.fetch_add(1, std::memory_order_acq_rel);
        struct CallbackGuard
        {
            std::atomic<std::uint32_t>& count;
            ~CallbackGuard() { count.fetch_sub(1, std::memory_order_release); }
        } guard { self->callbacksInFlight_ };

        if (!self->acceptingCallbacks_.load(std::memory_order_acquire))
            return noErr;

        self->processInput(inputData);
        return noErr;
    }

    void processInput(const AudioBufferList* inputData) noexcept
    {
        callbackCount_.fetch_add(1, std::memory_order_relaxed);

        if (inputData == nullptr || inputData->mNumberBuffers == 0)
            return;

        UInt32 channelsSeen = 0;
        std::size_t frames = std::numeric_limits<std::size_t>::max();
        for (UInt32 index = 0; index < inputData->mNumberBuffers; ++index)
        {
            const auto& buffer = inputData->mBuffers[index];
            if (buffer.mData == nullptr || buffer.mNumberChannels == 0)
                continue;

            channelsSeen += buffer.mNumberChannels;
            const auto stride = frameStride(buffer.mNumberChannels);
            if (stride == 0)
            {
                unsupportedLayout_.store(true, std::memory_order_relaxed);
                return;
            }

            frames = std::min(frames,
                              static_cast<std::size_t>(buffer.mDataByteSize) / stride);
        }

        const auto requiredChannels = static_cast<UInt32>(tapFormat_.mChannelsPerFrame);
        if (channelsSeen < requiredChannels || frames == std::numeric_limits<std::size_t>::max())
        {
            unsupportedLayout_.store(true, std::memory_order_relaxed);
            return;
        }

        if (frames > maxFrames_)
        {
            frames = maxFrames_;
            bufferOverflow_.store(true, std::memory_order_relaxed);
        }
        if (frames == 0)
            return;

        // Core Audio has no tap-authorization query. A valid input buffer is
        // the first public signal that recording has actually begun.
        permission_.store(PermissionState::granted, std::memory_order_release);

        for (std::size_t channel = 0; channel < planarPointers_.size(); ++channel)
        {
            auto* destination = planarStorage_.data() + channel * maxFrames_;
            planarPointers_[channel] = destination;

            const AudioBuffer* sourceBuffer = nullptr;
            UInt32 localChannel = 0;
            UInt32 channelBase = 0;
            for (UInt32 index = 0; index < inputData->mNumberBuffers; ++index)
            {
                const auto& candidate = inputData->mBuffers[index];
                const auto nextBase = channelBase + candidate.mNumberChannels;
                if (channel >= channelBase && channel < nextBase)
                {
                    sourceBuffer = &candidate;
                    localChannel = static_cast<UInt32>(channel) - channelBase;
                    break;
                }
                channelBase = nextBase;
            }

            if (sourceBuffer == nullptr || sourceBuffer->mData == nullptr)
            {
                unsupportedLayout_.store(true, std::memory_order_relaxed);
                return;
            }

            const auto stride = frameStride(sourceBuffer->mNumberChannels);
            const auto sampleOffset = static_cast<std::size_t>(localChannel) * containerBytes_;
            const auto* source = static_cast<const std::uint8_t*>(sourceBuffer->mData);
            for (std::size_t frame = 0; frame < frames; ++frame)
                destination[frame] = readSample(source + frame * stride + sampleOffset);
        }

        const auto callback = callback_.load(std::memory_order_acquire);
        if (callback == nullptr)
            return;

        try
        {
            callback(callbackContext_.load(std::memory_order_acquire),
                     planarPointers_.data(),
                     static_cast<int>(planarPointers_.size()),
                     static_cast<int>(frames),
                     tapFormat_.mSampleRate);
            framesCaptured_.fetch_add(static_cast<std::uint64_t>(frames),
                                      std::memory_order_relaxed);
        }
        catch (...)
        {
            callbackThrew_.store(true, std::memory_order_relaxed);
        }
    }

    std::size_t frameStride(UInt32 bufferChannels) const noexcept
    {
        if (bufferChannels == 0)
            return 0;

        if (nonInterleaved_)
            return static_cast<std::size_t>(tapFormat_.mBytesPerFrame) * bufferChannels;

        if (bufferChannels == tapFormat_.mChannelsPerFrame)
            return tapFormat_.mBytesPerFrame;

        return containerBytes_ * bufferChannels;
    }

    float readSample(const std::uint8_t* bytes) const noexcept
    {
        if (floatFormat_)
        {
            if (containerBytes_ == sizeof(float))
            {
                float value = 0.0F;
                std::memcpy(&value, bytes, sizeof(value));
                return value;
            }

            double value = 0.0;
            std::memcpy(&value, bytes, sizeof(value));
            return static_cast<float>(value);
        }

        std::uint64_t raw = 0;
        if (bigEndian_)
        {
            for (std::size_t index = 0; index < containerBytes_; ++index)
                raw = (raw << 8U) | bytes[index];
        }
        else
        {
            for (std::size_t index = 0; index < containerBytes_; ++index)
                raw |= static_cast<std::uint64_t>(bytes[index]) << (8U * index);
        }

        const auto containerBits = static_cast<unsigned int>(containerBytes_ * 8U);
        const auto validBits = static_cast<unsigned int>(tapFormat_.mBitsPerChannel);
        if (alignedHigh_ && validBits < containerBits)
            raw >>= containerBits - validBits;

        const auto mask = validBits == 64U
                              ? std::numeric_limits<std::uint64_t>::max()
                              : ((std::uint64_t { 1 } << validBits) - 1U);
        raw &= mask;

        const auto midpoint = std::uint64_t { 1 } << (validBits - 1U);
        if (signedInteger_)
        {
            const auto signedValue = (raw & midpoint) != 0
                                         ? static_cast<std::int64_t>(raw | ~mask)
                                         : static_cast<std::int64_t>(raw);
            return static_cast<float>(static_cast<double>(signedValue)
                                      / static_cast<double>(midpoint));
        }

        return static_cast<float>((static_cast<double>(raw) - static_cast<double>(midpoint))
                                  / static_cast<double>(midpoint));
    }

    std::string validateFormatLocked()
    {
        if (tapFormat_.mFormatID != kAudioFormatLinearPCM)
            return "Core Audio tap format is not linear PCM";
        if (tapFormat_.mSampleRate <= 0.0 || tapFormat_.mChannelsPerFrame == 0
            || tapFormat_.mBytesPerFrame == 0 || tapFormat_.mBitsPerChannel == 0)
            return "Core Audio tap returned an incomplete PCM format";
        if (tapFormat_.mChannelsPerFrame > 256)
            return "Core Audio tap returned too many channels";

        nonInterleaved_ = (tapFormat_.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0;
        floatFormat_ = (tapFormat_.mFormatFlags & kAudioFormatFlagIsFloat) != 0;
        signedInteger_ = (tapFormat_.mFormatFlags & kAudioFormatFlagIsSignedInteger) != 0;
        bigEndian_ = (tapFormat_.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0;
        alignedHigh_ = (tapFormat_.mFormatFlags & kAudioFormatFlagIsAlignedHigh) != 0;

        if (nonInterleaved_)
            containerBytes_ = tapFormat_.mBytesPerFrame;
        else
        {
            if (tapFormat_.mBytesPerFrame % tapFormat_.mChannelsPerFrame != 0)
                return "Core Audio tap returned an unsupported interleaved PCM stride";
            containerBytes_ = tapFormat_.mBytesPerFrame / tapFormat_.mChannelsPerFrame;
        }

        if (floatFormat_)
        {
            if ((containerBytes_ != sizeof(float) || tapFormat_.mBitsPerChannel != 32)
                && (containerBytes_ != sizeof(double) || tapFormat_.mBitsPerChannel != 64))
                return "Core Audio tap float format must be Float32 or Float64";
            if (bigEndian_)
                return "Big-endian Core Audio floating-point taps are unsupported";
        }
        else
        {
            if (containerBytes_ == 0 || containerBytes_ > sizeof(std::uint32_t)
                || tapFormat_.mBitsPerChannel > containerBytes_ * 8U
                || tapFormat_.mBitsPerChannel > 32)
                return "Core Audio tap integer PCM format is unsupported";
        }

        return {};
    }

    API_AVAILABLE(macos(14.2))
    std::string createGraphLocked(const NativeSystemAudioEndpoint& endpoint)
    {
        @autoreleasepool
        {
            NSString* deviceUid = [NSString stringWithUTF8String:endpoint.id.c_str()];
            if (deviceUid == nil)
                return "Core Audio output endpoint UID is not valid UTF-8";

            CATapDescription* description =
                [[CATapDescription alloc] initExcludingProcesses:@[]
                                                    andDeviceUID:deviceUid
                                                       withStream:0];
            if (description == nil)
                return "Core Audio could not create a tap description";

            description.name = @"StruKture Native System Audio";
            description.privateTap = YES;
            description.muteBehavior = CATapUnmuted;

            const auto tapStatus = AudioHardwareCreateProcessTap(description, &tapId_);
            [description release];
            if (tapStatus != noErr)
            {
                if (tapStatus == kAudioDevicePermissionsError)
                    permission_.store(PermissionState::denied, std::memory_order_release);
                return statusFailure("Creating the Core Audio process tap", tapStatus);
            }

            auto formatAddress = propertyAddress(kAudioTapPropertyFormat);
            UInt32 formatSize = static_cast<UInt32>(sizeof(tapFormat_));
            auto status = AudioObjectGetPropertyData(tapId_,
                                                     &formatAddress,
                                                     0,
                                                     nullptr,
                                                     &formatSize,
                                                     &tapFormat_);
            if (status != noErr)
                return statusFailure("Reading the Core Audio tap format", status);

            if (const auto formatError = validateFormatLocked(); !formatError.empty())
                return formatError;

            CFStringRef tapUid = nullptr;
            status = getProperty(tapId_,
                                 kAudioTapPropertyUID,
                                 kAudioObjectPropertyScopeGlobal,
                                 tapUid);
            if (status != noErr || tapUid == nullptr)
            {
                if (status != noErr)
                    return statusFailure("Reading the Core Audio tap UID", status);
                return "Core Audio returned an empty tap UID";
            }

            NSString* aggregateUid = [[NSUUID UUID] UUIDString];
            NSDictionary* tapEntry = @{
                (__bridge NSString*)CFSTR(kAudioSubTapUIDKey): (__bridge NSString*)tapUid,
                (__bridge NSString*)CFSTR(kAudioSubTapDriftCompensationKey): @YES
            };
            NSDictionary* aggregateDescription = @{
                (__bridge NSString*)CFSTR(kAudioAggregateDeviceNameKey):
                    @"StruKture Native System Audio",
                (__bridge NSString*)CFSTR(kAudioAggregateDeviceUIDKey): aggregateUid,
                (__bridge NSString*)CFSTR(kAudioAggregateDeviceIsPrivateKey): @YES,
                (__bridge NSString*)CFSTR(kAudioAggregateDeviceTapAutoStartKey): @NO,
                (__bridge NSString*)CFSTR(kAudioAggregateDeviceTapListKey): @[ tapEntry ]
            };

            status = AudioHardwareCreateAggregateDevice(
                (__bridge CFDictionaryRef)aggregateDescription,
                &aggregateDeviceId_);
            CFRelease(tapUid);
            if (status != noErr)
            {
                if (status == kAudioDevicePermissionsError)
                    permission_.store(PermissionState::denied, std::memory_order_release);
                return statusFailure("Creating the private Core Audio tap aggregate", status);
            }

            UInt32 blockSize = 0;
            status = getProperty(aggregateDeviceId_,
                                 kAudioDevicePropertyBufferFrameSize,
                                 kAudioObjectPropertyScopeGlobal,
                                 blockSize);
            if (status != noErr || blockSize == 0)
            {
                if (status != noErr)
                    return statusFailure("Reading the Core Audio aggregate buffer size", status);
                return "Core Audio returned a zero aggregate buffer size";
            }

            AudioValueRange blockRange {};
            const auto rangeStatus = getProperty(aggregateDeviceId_,
                                                 kAudioDevicePropertyBufferFrameSizeRange,
                                                 kAudioObjectPropertyScopeGlobal,
                                                 blockRange);
            std::size_t allocationFrames = blockSize;
            if (rangeStatus == noErr && blockRange.mMaximum >= 1.0)
                allocationFrames = std::max(allocationFrames,
                                            static_cast<std::size_t>(blockRange.mMaximum));
            if (allocationFrames > 65536)
                return "Core Audio aggregate requires an unsafe capture-buffer size";

            const auto channels = static_cast<std::size_t>(tapFormat_.mChannelsPerFrame);
            if (channels > std::numeric_limits<std::size_t>::max() / allocationFrames)
                return "Core Audio capture-buffer dimensions overflow";

            maxFrames_ = allocationFrames;
            planarStorage_.assign(channels * maxFrames_, 0.0F);
            planarPointers_.assign(channels, nullptr);

            UInt32 deviceLatency = 0;
            UInt32 safetyOffset = 0;
            (void)getProperty(aggregateDeviceId_,
                              kAudioDevicePropertyLatency,
                              kAudioObjectPropertyScopeInput,
                              deviceLatency);
            (void)getProperty(aggregateDeviceId_,
                              kAudioDevicePropertySafetyOffset,
                              kAudioObjectPropertyScopeInput,
                              safetyOffset);

            UInt32 streamLatency = 0;
            auto streamsAddress = propertyAddress(kAudioDevicePropertyStreams,
                                                  kAudioObjectPropertyScopeInput);
            UInt32 streamsSize = 0;
            if (AudioObjectGetPropertyDataSize(aggregateDeviceId_,
                                               &streamsAddress,
                                               0,
                                               nullptr,
                                               &streamsSize) == noErr
                && streamsSize >= sizeof(AudioObjectID))
            {
                std::vector<AudioObjectID> streams(streamsSize / sizeof(AudioObjectID),
                                                   kAudioObjectUnknown);
                if (AudioObjectGetPropertyData(aggregateDeviceId_,
                                               &streamsAddress,
                                               0,
                                               nullptr,
                                               &streamsSize,
                                               streams.data()) == noErr)
                {
                    for (const auto stream : streams)
                    {
                        UInt32 currentLatency = 0;
                        if (getProperty(stream,
                                        kAudioStreamPropertyLatency,
                                        kAudioObjectPropertyScopeGlobal,
                                        currentLatency) == noErr)
                            streamLatency = std::max(streamLatency, currentLatency);
                    }
                }
            }

            status = AudioDeviceCreateIOProcID(aggregateDeviceId_,
                                               &NativeSystemAudioCaptureMac::ioProc,
                                               this,
                                               &ioProcId_);
            if (status != noErr)
                return statusFailure("Creating the Core Audio aggregate IO callback", status);

            const auto latencyFrames = static_cast<double>(deviceLatency)
                                       + static_cast<double>(safetyOffset)
                                       + static_cast<double>(streamLatency)
                                       + static_cast<double>(blockSize);
            {
                std::lock_guard<std::mutex> infoLock(infoMutex_);
                info_.sampleRate = tapFormat_.mSampleRate;
                info_.channels = static_cast<int>(tapFormat_.mChannelsPerFrame);
                info_.blockSize = static_cast<int>(blockSize);
                info_.latencyMs = latencyFrames * 1000.0 / tapFormat_.mSampleRate;
                info_.error.clear();
            }
        }

        return {};
    }

    void waitForCallbacks() noexcept
    {
        while (callbacksInFlight_.load(std::memory_order_acquire) != 0)
            std::this_thread::yield();
    }

    void teardownLocked()
    {
        acceptingCallbacks_.store(false, std::memory_order_release);
        active_.store(false, std::memory_order_release);

        std::string cleanupError;
        if (ioStarted_ && aggregateDeviceId_ != kAudioObjectUnknown && ioProcId_ != nullptr)
        {
            const auto status = AudioDeviceStop(aggregateDeviceId_, ioProcId_);
            if (status != noErr)
                cleanupError = statusFailure("Stopping the Core Audio tap aggregate", status);
        }
        ioStarted_ = false;

        if (aggregateDeviceId_ != kAudioObjectUnknown && ioProcId_ != nullptr)
        {
            const auto status = AudioDeviceDestroyIOProcID(aggregateDeviceId_, ioProcId_);
            if (status != noErr && cleanupError.empty())
                cleanupError = statusFailure("Destroying the Core Audio aggregate IO callback", status);
        }
        ioProcId_ = nullptr;
        waitForCallbacks();

        if (aggregateDeviceId_ != kAudioObjectUnknown)
        {
            const auto status = AudioHardwareDestroyAggregateDevice(aggregateDeviceId_);
            if (status != noErr && cleanupError.empty())
                cleanupError = statusFailure("Destroying the Core Audio tap aggregate", status);
        }
        aggregateDeviceId_ = kAudioObjectUnknown;

        if (tapId_ != kAudioObjectUnknown)
        {
            OSStatus status = noErr;
            if (@available(macOS 14.2, *))
                status = AudioHardwareDestroyProcessTap(tapId_);
            if (status != noErr && cleanupError.empty())
                cleanupError = statusFailure("Destroying the Core Audio process tap", status);
        }
        tapId_ = kAudioObjectUnknown;

        callback_.store(nullptr, std::memory_order_release);
        callbackContext_.store(nullptr, std::memory_order_release);
        configured_ = false;
        maxFrames_ = 0;
        planarPointers_.clear();
        planarStorage_.clear();
        tapFormat_ = {};

        if (!cleanupError.empty())
            setError(cleanupError);
    }

    void resetForOpen()
    {
        callbackCount_.store(0, std::memory_order_relaxed);
        framesCaptured_.store(0, std::memory_order_relaxed);
        bufferOverflow_.store(false, std::memory_order_relaxed);
        unsupportedLayout_.store(false, std::memory_order_relaxed);
        callbackThrew_.store(false, std::memory_order_relaxed);
        permission_.store(PermissionState::unknownUntilStart, std::memory_order_release);

        std::lock_guard<std::mutex> infoLock(infoMutex_);
        info_ = {};
        info_.backend = backendId();
        info_.permission = permissionText(PermissionState::unknownUntilStart);
    }

    NativeSystemAudioResult failOpen(std::string error)
    {
        teardownLocked();
        setError(error);
        return NativeSystemAudioResult::failure(std::move(error));
    }

    void setError(const std::string& error)
    {
        std::lock_guard<std::mutex> infoLock(infoMutex_);
        info_.error = error;
    }

    void clearError()
    {
        std::lock_guard<std::mutex> infoLock(infoMutex_);
        info_.error.clear();
    }

    mutable std::mutex lifecycleMutex_;
    mutable std::mutex infoMutex_;
    NativeSystemAudioStreamInfo info_;

    AudioObjectID tapId_ = kAudioObjectUnknown;
    AudioObjectID aggregateDeviceId_ = kAudioObjectUnknown;
    AudioDeviceIOProcID ioProcId_ = nullptr;
    AudioStreamBasicDescription tapFormat_ {};

    bool configured_ = false;
    bool ioStarted_ = false;
    bool nonInterleaved_ = false;
    bool floatFormat_ = false;
    bool signedInteger_ = false;
    bool bigEndian_ = false;
    bool alignedHigh_ = false;
    std::size_t containerBytes_ = 0;
    std::size_t maxFrames_ = 0;
    std::vector<float> planarStorage_;
    std::vector<const float*> planarPointers_;

    std::atomic<AudioCallback> callback_ { nullptr };
    std::atomic<void*> callbackContext_ { nullptr };
    std::atomic<bool> acceptingCallbacks_ { false };
    std::atomic<bool> active_ { false };
    std::atomic<std::uint32_t> callbacksInFlight_ { 0 };
    std::atomic<std::uint64_t> callbackCount_ { 0 };
    std::atomic<std::uint64_t> framesCaptured_ { 0 };
    std::atomic<PermissionState> permission_ { PermissionState::unknownUntilStart };
    std::atomic<bool> bufferOverflow_ { false };
    std::atomic<bool> unsupportedLayout_ { false };
    std::atomic<bool> callbackThrew_ { false };
};
} // namespace

std::unique_ptr<NativeSystemAudioCapture> createNativeSystemAudioCapture()
{
    return std::make_unique<NativeSystemAudioCaptureMac>();
}
} // namespace strukture::audio
