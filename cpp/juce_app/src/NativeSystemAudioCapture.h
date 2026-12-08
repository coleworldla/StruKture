#pragma once

#include <cstdint>
#include <memory>
#include <string>
#include <utility>
#include <vector>

namespace strukture::audio
{
namespace detail
{
constexpr bool shouldCountStreamDiscontinuity(bool hasPreviousPacket,
                                              bool packetIsDiscontinuous) noexcept
{
    return hasPreviousPacket && packetIsDiscontinuous;
}
} // namespace detail

struct NativeSystemAudioEndpoint
{
    std::string id;
    std::string name;
    bool isDefault = false;
};

struct NativeSystemAudioStreamInfo
{
    std::string backend;
    std::string endpointId;
    std::string endpointName;
    std::string permission = "unknown";
    std::string error;
    double sampleRate = 0.0;
    double latencyMs = 0.0;
    int channels = 0;
    int blockSize = 0;
    bool active = false;
    std::uint64_t callbacks = 0;
    std::uint64_t framesCaptured = 0;
    std::uint64_t silentFrames = 0;
    std::uint64_t discontinuities = 0;
};

struct NativeSystemAudioResult
{
    bool ok = false;
    std::string error;

    static NativeSystemAudioResult success() { return { true, {} }; }
    static NativeSystemAudioResult failure(std::string message)
    {
        return { false, std::move(message) };
    }
};

class NativeSystemAudioCapture
{
public:
    using AudioCallback = void (*)(void* context,
                                   const float* const* channels,
                                   int numChannels,
                                   int numFrames,
                                   double sampleRate);

    // AudioCallback runs on a platform realtime thread and must not invoke
    // open(), start(), stop(), or destroy this backend. Lifecycle is owned by
    // the analyzer/control thread; stop() remains synchronous for that caller.

    virtual ~NativeSystemAudioCapture() = default;

    virtual std::string backendId() const = 0;
    virtual std::vector<NativeSystemAudioEndpoint> listEndpoints() = 0;

    // open() configures a stream but must not deliver callbacks. This lets the
    // analyzer allocate its realtime scratch and dataset writer before start().
    virtual NativeSystemAudioResult open(const std::string& endpointId,
                                         AudioCallback callback,
                                         void* callbackContext) = 0;
    virtual NativeSystemAudioResult start() = 0;

    // stop() is idempotent and does not return until callbacks have stopped.
    virtual void stop() noexcept = 0;
    virtual NativeSystemAudioStreamInfo streamInfo() const = 0;
};

std::unique_ptr<NativeSystemAudioCapture> createNativeSystemAudioCapture();
} // namespace strukture::audio
