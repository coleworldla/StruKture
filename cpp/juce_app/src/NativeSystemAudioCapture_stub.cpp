#include "NativeSystemAudioCapture.h"

namespace strukture::audio
{
namespace
{
class UnavailableSystemAudioCapture final : public NativeSystemAudioCapture
{
public:
    std::string backendId() const override { return "unavailable"; }
    std::vector<NativeSystemAudioEndpoint> listEndpoints() override { return {}; }

    NativeSystemAudioResult open(const std::string&, AudioCallback, void*) override
    {
        info.error = "Native system-audio capture is unavailable on this platform.";
        return NativeSystemAudioResult::failure(info.error);
    }

    NativeSystemAudioResult start() override
    {
        return NativeSystemAudioResult::failure(
            "Native system-audio capture is unavailable on this platform.");
    }

    void stop() noexcept override { info.active = false; }
    NativeSystemAudioStreamInfo streamInfo() const override { return info; }

private:
    NativeSystemAudioStreamInfo info { "unavailable" };
};
} // namespace

std::unique_ptr<NativeSystemAudioCapture> createNativeSystemAudioCapture()
{
    return std::make_unique<UnavailableSystemAudioCapture>();
}
} // namespace strukture::audio
