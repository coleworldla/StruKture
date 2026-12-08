#include "NativeSystemAudioCapture.h"

#if ! defined(_WIN32)
#error "NativeSystemAudioCapture_windows.cpp is Windows-only"
#endif

#if ! defined(NOMINMAX)
#define NOMINMAX 1
#endif
#include <Windows.h>
#include <avrt.h>
#include <audioclient.h>
#include <ksmedia.h>
#include <mmdeviceapi.h>
#include <propkeydef.h>
#include <functiondiscoverykeys_devpkey.h>
#include <propsys.h>
#include <wrl/client.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <iomanip>
#include <iterator>
#include <limits>
#include <mutex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "uuid.lib")
#pragma comment(lib, "avrt.lib")

namespace strukture::audio
{
namespace
{
using Microsoft::WRL::ComPtr;

constexpr const char* kBackendId = "windows_wasapi_loopback";
constexpr const char* kPermission = "not_required";

class ComApartment final
{
public:
    ComApartment()
        : result_(CoInitializeEx(nullptr, COINIT_MULTITHREADED)),
          ownsInitialization_(SUCCEEDED(result_))
    {
    }

    ~ComApartment()
    {
        if (ownsInitialization_)
            CoUninitialize();
    }

    bool isUsable() const noexcept
    {
        // Enumeration may be called from an STA UI thread. COM is usable in
        // that case even though this call cannot change the apartment model.
        return SUCCEEDED(result_) || result_ == RPC_E_CHANGED_MODE;
    }

    HRESULT result() const noexcept { return result_; }

private:
    HRESULT result_ = E_FAIL;
    bool ownsInitialization_ = false;
};

class UniqueHandle final
{
public:
    UniqueHandle() = default;
    explicit UniqueHandle(HANDLE handle) noexcept : handle_(handle) {}
    ~UniqueHandle() { reset(); }

    UniqueHandle(const UniqueHandle&) = delete;
    UniqueHandle& operator=(const UniqueHandle&) = delete;

    HANDLE get() const noexcept { return handle_; }
    explicit operator bool() const noexcept { return handle_ != nullptr; }

    void reset(HANDLE replacement = nullptr) noexcept
    {
        if (handle_ != nullptr)
            CloseHandle(handle_);
        handle_ = replacement;
    }

private:
    HANDLE handle_ = nullptr;
};

class MmcssRegistration final
{
public:
    MmcssRegistration() noexcept
    {
        handle_ = AvSetMmThreadCharacteristicsW(L"Pro Audio", &taskIndex_);
        if (handle_ == nullptr)
        {
            taskIndex_ = 0;
            handle_ = AvSetMmThreadCharacteristicsW(L"Audio", &taskIndex_);
        }
        if (handle_ != nullptr)
            (void) AvSetMmThreadPriority(handle_, AVRT_PRIORITY_HIGH);
    }

    ~MmcssRegistration()
    {
        if (handle_ != nullptr)
            (void) AvRevertMmThreadCharacteristics(handle_);
    }

    MmcssRegistration(const MmcssRegistration&) = delete;
    MmcssRegistration& operator=(const MmcssRegistration&) = delete;

private:
    HANDLE handle_ = nullptr;
    DWORD taskIndex_ = 0;
};

template <typename Function>
class ScopeExit final
{
public:
    explicit ScopeExit(Function function) : function_(std::move(function)) {}
    ~ScopeExit() noexcept
    {
        try
        {
            function_();
        }
        catch (...)
        {
        }
    }

    ScopeExit(const ScopeExit&) = delete;
    ScopeExit& operator=(const ScopeExit&) = delete;

private:
    Function function_;
};

template <typename Function>
ScopeExit<Function> makeScopeExit(Function function)
{
    return ScopeExit<Function>(std::move(function));
}

struct CoTaskMemFormatDeleter
{
    void operator()(WAVEFORMATEX* value) const noexcept { CoTaskMemFree(value); }
};

using UniqueWaveFormat = std::unique_ptr<WAVEFORMATEX, CoTaskMemFormatDeleter>;

std::string wideToUtf8(const wchar_t* value)
{
    if (value == nullptr || *value == L'\0')
        return {};

    const auto required = WideCharToMultiByte(CP_UTF8,
                                               WC_ERR_INVALID_CHARS,
                                               value,
                                               -1,
                                               nullptr,
                                               0,
                                               nullptr,
                                               nullptr);
    if (required <= 1)
        return {};

    // WideCharToMultiByte includes the trailing NUL in `required` when its
    // input length is -1, so keep room for it during conversion.
    std::string converted(static_cast<std::size_t>(required), '\0');
    const auto written = WideCharToMultiByte(CP_UTF8,
                                              WC_ERR_INVALID_CHARS,
                                              value,
                                              -1,
                                              converted.data(),
                                              required,
                                              nullptr,
                                              nullptr);
    if (written != required)
        return {};
    converted.resize(static_cast<std::size_t>(required - 1));
    return converted;
}

bool utf8ToWide(const std::string& value, std::wstring& converted)
{
    converted.clear();
    if (value.empty())
        return true;
    if (value.size() > static_cast<std::size_t>(std::numeric_limits<int>::max()))
        return false;

    const auto required = MultiByteToWideChar(CP_UTF8,
                                               MB_ERR_INVALID_CHARS,
                                               value.data(),
                                               static_cast<int>(value.size()),
                                               nullptr,
                                               0);
    if (required <= 0)
        return false;

    converted.resize(static_cast<std::size_t>(required));
    const auto written = MultiByteToWideChar(CP_UTF8,
                                              MB_ERR_INVALID_CHARS,
                                              value.data(),
                                              static_cast<int>(value.size()),
                                              converted.data(),
                                              required);
    return written == required;
}

std::string trimMessage(std::string value)
{
    const auto isWhitespace = [](unsigned char c) { return c == ' ' || c == '\t' || c == '\r' || c == '\n'; };
    while (! value.empty() && isWhitespace(static_cast<unsigned char>(value.back())))
        value.pop_back();
    std::size_t first = 0;
    while (first < value.size() && isWhitespace(static_cast<unsigned char>(value[first])))
        ++first;
    if (first != 0)
        value.erase(0, first);
    return value;
}

std::string hresultText(HRESULT result)
{
    std::ostringstream stream;
    stream << "HRESULT 0x" << std::uppercase << std::hex << std::setfill('0')
           << std::setw(8) << static_cast<std::uint32_t>(result);

    wchar_t systemMessage[512] {};
    const auto length = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                                       nullptr,
                                       static_cast<DWORD>(result),
                                       MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
                                       systemMessage,
                                       static_cast<DWORD>(std::size(systemMessage)),
                                       nullptr);
    if (length > 0)
    {
        const auto message = trimMessage(wideToUtf8(systemMessage));
        if (! message.empty())
            stream << ": " << message;
    }
    return stream.str();
}

bool supportsEventDrivenLoopback(std::string& error)
{
    error.clear();

    // VersionHelpers is manifest-sensitive and can report Windows 8 on a
    // modern host. RtlGetVersion returns the actual kernel build, which lets us
    // enforce the Windows 10 1703 event-driven loopback floor deterministically.
    using RtlGetVersionFunction = LONG (WINAPI*)(OSVERSIONINFOW*);
    const auto ntdll = GetModuleHandleW(L"ntdll.dll");
    const auto getVersion = ntdll == nullptr
        ? nullptr
        : reinterpret_cast<RtlGetVersionFunction>(GetProcAddress(ntdll, "RtlGetVersion"));
    if (getVersion == nullptr)
    {
        error = "Could not query the Windows build required for native WASAPI loopback; "
                "Windows 10 version 1703 (build 15063) or newer is required and no microphone fallback was attempted";
        return false;
    }

    OSVERSIONINFOW version {};
    version.dwOSVersionInfoSize = static_cast<DWORD>(sizeof(version));
    const auto status = getVersion(&version);
    if (status < 0)
    {
        std::ostringstream message;
        message << "Could not query the Windows build required for native WASAPI loopback "
                << "(NTSTATUS 0x" << std::uppercase << std::hex << std::setfill('0')
                << std::setw(8) << static_cast<std::uint32_t>(status) << "); "
                << "Windows 10 version 1703 (build 15063) or newer is required and no microphone fallback was attempted";
        error = message.str();
        return false;
    }

    constexpr DWORD minimumMajor = 10;
    constexpr DWORD minimumBuild = 15063;
    const bool supported = version.dwMajorVersion > minimumMajor
        || (version.dwMajorVersion == minimumMajor && version.dwBuildNumber >= minimumBuild);
    if (! supported)
    {
        std::ostringstream message;
        message << "Native WASAPI event-driven loopback requires Windows 10 version 1703 "
                << "(build 15063) or newer; detected "
                << version.dwMajorVersion << '.' << version.dwMinorVersion
                << " build " << version.dwBuildNumber
                << "; no microphone fallback was attempted";
        error = message.str();
    }
    return supported;
}

bool isEndpointInvalidation(HRESULT result) noexcept
{
    return result == AUDCLNT_E_DEVICE_INVALIDATED
        || result == AUDCLNT_E_RESOURCES_INVALIDATED
        || result == AUDCLNT_E_SERVICE_NOT_RUNNING;
}

std::string failureMessage(const char* operation,
                           HRESULT result,
                           const std::string& formatDescription = {})
{
    std::string message = std::string(operation) + " failed (" + hresultText(result) + ")";
    if (isEndpointInvalidation(result))
        message += "; WASAPI render endpoint invalidated";
    if (! formatDescription.empty())
        message += "; mix format=" + formatDescription;
    return message;
}

HRESULT deviceId(IMMDevice* device, std::string& result)
{
    result.clear();
    LPWSTR value = nullptr;
    const auto status = device->GetId(&value);
    if (SUCCEEDED(status))
        result = wideToUtf8(value);
    CoTaskMemFree(value);
    return status;
}

std::string deviceFriendlyName(IMMDevice* device, const std::string& fallback)
{
    ComPtr<IPropertyStore> properties;
    if (FAILED(device->OpenPropertyStore(STGM_READ, properties.GetAddressOf())))
        return fallback;

    PROPVARIANT value;
    PropVariantInit(&value);
    const auto status = properties->GetValue(PKEY_Device_FriendlyName, &value);
    std::string name;
    if (SUCCEEDED(status))
    {
        if (value.vt == VT_LPWSTR)
            name = wideToUtf8(value.pwszVal);
        else if (value.vt == VT_BSTR)
            name = wideToUtf8(value.bstrVal);
    }
    PropVariantClear(&value);
    return name.empty() ? fallback : name;
}

HRESULT defaultRenderEndpoint(IMMDeviceEnumerator* enumerator, IMMDevice** endpoint)
{
    auto status = enumerator->GetDefaultAudioEndpoint(eRender, eMultimedia, endpoint);
    if (status == E_NOTFOUND)
        status = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, endpoint);
    return status;
}

enum class SampleEncoding
{
    float32,
    float64,
    pcm16,
    pcm24Packed,
    pcm24In32,
    pcm32,
};

struct ParsedMixFormat
{
    SampleEncoding encoding = SampleEncoding::float32;
    UINT32 channels = 0;
    UINT32 bytesPerSample = 0;
    UINT32 blockAlign = 0;
    double sampleRate = 0.0;
    std::string description;
};

bool parseMixFormat(const WAVEFORMATEX* format,
                    ParsedMixFormat& parsed,
                    std::string& error)
{
    if (format == nullptr)
    {
        error = "WASAPI returned a null mix format";
        return false;
    }
    if (format->nChannels == 0 || format->nChannels > 64 || format->nSamplesPerSec == 0)
    {
        error = "WASAPI mix format has an invalid channel count or sample rate";
        return false;
    }
    if (format->nBlockAlign == 0 || format->nBlockAlign % format->nChannels != 0)
    {
        error = "WASAPI mix format has an invalid block alignment";
        return false;
    }

    const auto bytesPerSample = static_cast<UINT32>(format->nBlockAlign / format->nChannels);
    if (format->wBitsPerSample == 0
        || format->wBitsPerSample % 8 != 0
        || bytesPerSample * 8u != format->wBitsPerSample)
    {
        error = "WASAPI mix format has an invalid sample-container size";
        return false;
    }

    WORD validBits = format->wBitsPerSample;
    bool isFloat = format->wFormatTag == WAVE_FORMAT_IEEE_FLOAT;
    bool isPcm = format->wFormatTag == WAVE_FORMAT_PCM;

    if (format->wFormatTag == WAVE_FORMAT_EXTENSIBLE)
    {
        constexpr auto requiredExtensionBytes = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
        if (format->cbSize < requiredExtensionBytes)
        {
            error = "WASAPI WAVE_FORMAT_EXTENSIBLE payload is truncated";
            return false;
        }
        const auto* extensible = reinterpret_cast<const WAVEFORMATEXTENSIBLE*>(format);
        validBits = extensible->Samples.wValidBitsPerSample;
        if (validBits == 0 || validBits > format->wBitsPerSample)
        {
            error = "WASAPI WAVE_FORMAT_EXTENSIBLE has invalid valid-bit precision";
            return false;
        }
        isFloat = IsEqualGUID(extensible->SubFormat, KSDATAFORMAT_SUBTYPE_IEEE_FLOAT) != FALSE;
        isPcm = IsEqualGUID(extensible->SubFormat, KSDATAFORMAT_SUBTYPE_PCM) != FALSE;
        if (isFloat && validBits != format->wBitsPerSample)
        {
            error = "WASAPI extensible IEEE-float precision does not match its sample container";
            return false;
        }
    }

    if (isFloat && format->wBitsPerSample == 32 && bytesPerSample == 4)
        parsed.encoding = SampleEncoding::float32;
    else if (isFloat && format->wBitsPerSample == 64 && bytesPerSample == 8)
        parsed.encoding = SampleEncoding::float64;
    else if (isPcm && format->wBitsPerSample == 16 && validBits == 16 && bytesPerSample == 2)
        parsed.encoding = SampleEncoding::pcm16;
    else if (isPcm && format->wBitsPerSample == 24 && validBits == 24 && bytesPerSample == 3)
        parsed.encoding = SampleEncoding::pcm24Packed;
    else if (isPcm && format->wBitsPerSample == 32 && validBits == 24 && bytesPerSample == 4)
        parsed.encoding = SampleEncoding::pcm24In32;
    else if (isPcm && format->wBitsPerSample == 32 && validBits == 32 && bytesPerSample == 4)
        parsed.encoding = SampleEncoding::pcm32;
    else
    {
        std::ostringstream message;
        message << "unsupported WASAPI mix format: tag=" << format->wFormatTag
                << ", bits=" << format->wBitsPerSample
                << ", validBits=" << validBits
                << ", bytesPerSample=" << bytesPerSample
                << ", channels=" << format->nChannels;
        error = message.str();
        return false;
    }

    const char* encodingName = "unknown";
    switch (parsed.encoding)
    {
        case SampleEncoding::float32: encodingName = "float32"; break;
        case SampleEncoding::float64: encodingName = "float64"; break;
        case SampleEncoding::pcm16: encodingName = "pcm16"; break;
        case SampleEncoding::pcm24Packed: encodingName = "pcm24-packed"; break;
        case SampleEncoding::pcm24In32: encodingName = "pcm24-in-32"; break;
        case SampleEncoding::pcm32: encodingName = "pcm32"; break;
    }

    parsed.channels = format->nChannels;
    parsed.bytesPerSample = bytesPerSample;
    parsed.blockAlign = format->nBlockAlign;
    parsed.sampleRate = static_cast<double>(format->nSamplesPerSec);
    parsed.description = std::string(encodingName) + "/"
        + std::to_string(format->nSamplesPerSec) + "Hz/"
        + std::to_string(format->nChannels) + "ch";
    return true;
}

float finiteFloat(float value) noexcept
{
    return std::isfinite(value) ? value : 0.0f;
}

void convertPacket(const BYTE* interleaved,
                   UINT32 frames,
                   DWORD flags,
                   const ParsedMixFormat& format,
                   std::vector<float>& planar,
                   UINT32 planarCapacityFrames) noexcept
{
    if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) != 0 || interleaved == nullptr)
    {
        for (UINT32 channel = 0; channel < format.channels; ++channel)
        {
            auto* destination = planar.data()
                + static_cast<std::size_t>(channel) * planarCapacityFrames;
            std::fill_n(destination, frames, 0.0f);
        }
        return;
    }

    for (UINT32 frame = 0; frame < frames; ++frame)
    {
        const auto* frameData = interleaved + static_cast<std::size_t>(frame) * format.blockAlign;
        for (UINT32 channel = 0; channel < format.channels; ++channel)
        {
            const auto* source = frameData + static_cast<std::size_t>(channel) * format.bytesPerSample;
            float sample = 0.0f;
            switch (format.encoding)
            {
                case SampleEncoding::float32:
                    std::memcpy(&sample, source, sizeof(sample));
                    sample = finiteFloat(sample);
                    break;

                case SampleEncoding::float64:
                {
                    double value = 0.0;
                    std::memcpy(&value, source, sizeof(value));
                    sample = std::isfinite(value) ? static_cast<float>(value) : 0.0f;
                    break;
                }

                case SampleEncoding::pcm16:
                {
                    std::int16_t value = 0;
                    std::memcpy(&value, source, sizeof(value));
                    sample = static_cast<float>(value) / 32768.0f;
                    break;
                }

                case SampleEncoding::pcm24Packed:
                {
                    const auto raw = static_cast<std::uint32_t>(source[0])
                        | (static_cast<std::uint32_t>(source[1]) << 8u)
                        | (static_cast<std::uint32_t>(source[2]) << 16u);
                    const auto value = (raw & 0x00800000u) != 0
                        ? static_cast<std::int32_t>(raw) - 0x01000000
                        : static_cast<std::int32_t>(raw);
                    sample = static_cast<float>(value) / 8388608.0f;
                    break;
                }

                case SampleEncoding::pcm24In32:
                {
                    // WAVEFORMATEXTENSIBLE valid bits are left-aligned inside
                    // their container, so the low eight bits are padding.
                    std::int32_t container = 0;
                    std::memcpy(&container, source, sizeof(container));
                    const auto value = container / 256;
                    sample = static_cast<float>(value) / 8388608.0f;
                    break;
                }

                case SampleEncoding::pcm32:
                {
                    std::int32_t value = 0;
                    std::memcpy(&value, source, sizeof(value));
                    sample = static_cast<float>(static_cast<double>(value) / 2147483648.0);
                    break;
                }
            }

            planar[static_cast<std::size_t>(channel) * planarCapacityFrames + frame] = sample;
        }
    }
}

class WindowsWasapiLoopbackCapture final : public NativeSystemAudioCapture
{
public:
    WindowsWasapiLoopbackCapture()
    {
        info_.backend = kBackendId;
        info_.permission = kPermission;
    }

    ~WindowsWasapiLoopbackCapture() override { stop(); }

    std::string backendId() const override { return kBackendId; }

    std::vector<NativeSystemAudioEndpoint> listEndpoints() override
    {
        std::vector<NativeSystemAudioEndpoint> endpoints;
        std::string supportError;
        if (! supportsEventDrivenLoopback(supportError))
        {
            recordEnumerationFailure(supportError);
            return endpoints;
        }

        ComApartment apartment;
        if (! apartment.isUsable())
        {
            recordEnumerationFailure(failureMessage("CoInitializeEx", apartment.result()));
            return endpoints;
        }

        ComPtr<IMMDeviceEnumerator> enumerator;
        auto status = CoCreateInstance(__uuidof(MMDeviceEnumerator),
                                       nullptr,
                                       CLSCTX_ALL,
                                       IID_PPV_ARGS(enumerator.GetAddressOf()));
        if (FAILED(status))
        {
            recordEnumerationFailure(failureMessage("CoCreateInstance(MMDeviceEnumerator)", status));
            return endpoints;
        }

        std::string defaultId;
        ComPtr<IMMDevice> defaultDevice;
        if (SUCCEEDED(defaultRenderEndpoint(enumerator.Get(), defaultDevice.GetAddressOf())))
            deviceId(defaultDevice.Get(), defaultId);

        ComPtr<IMMDeviceCollection> collection;
        status = enumerator->EnumAudioEndpoints(eRender,
                                                DEVICE_STATE_ACTIVE,
                                                collection.GetAddressOf());
        if (FAILED(status))
        {
            recordEnumerationFailure(failureMessage("IMMDeviceEnumerator::EnumAudioEndpoints(eRender)", status));
            return endpoints;
        }

        UINT count = 0;
        status = collection->GetCount(&count);
        if (FAILED(status))
        {
            recordEnumerationFailure(failureMessage("IMMDeviceCollection::GetCount", status));
            return endpoints;
        }

        endpoints.reserve(count);
        for (UINT index = 0; index < count; ++index)
        {
            ComPtr<IMMDevice> device;
            if (FAILED(collection->Item(index, device.GetAddressOf())))
                continue;

            std::string id;
            if (FAILED(deviceId(device.Get(), id)) || id.empty())
                continue;
            endpoints.push_back({ id, deviceFriendlyName(device.Get(), id), id == defaultId });
        }

        std::stable_sort(endpoints.begin(), endpoints.end(), [](const auto& left, const auto& right) {
            return left.isDefault && ! right.isDefault;
        });

        if (endpoints.empty())
            recordEnumerationFailure("No active WASAPI render endpoints were found");
        else
            clearEnumerationFailure();
        return endpoints;
    }

    NativeSystemAudioResult open(const std::string& endpointId,
                                 AudioCallback callback,
                                 void* callbackContext) override
    {
        if (isCaptureThread())
        {
            constexpr const char* message =
                "WASAPI loopback cannot be reopened from its capture callback; shutdown was requested";
            publishRuntimeFailure(message);
            requestWorkerStop();
            return NativeSystemAudioResult::failure(message);
        }

        const std::lock_guard<std::mutex> control(controlMutex_);
        stopImpl();

        if (callback == nullptr)
        {
            const std::string message = "WASAPI loopback open requires a non-null audio callback";
            setInfoError(message);
            return NativeSystemAudioResult::failure(message);
        }

        std::string supportError;
        if (! supportsEventDrivenLoopback(supportError))
        {
            setInfoError(supportError);
            return NativeSystemAudioResult::failure(supportError);
        }

        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            callback_ = callback;
            callbackContext_ = callbackContext;
            setupComplete_ = false;
            setupError_.clear();
            startRequested_ = false;
            startComplete_ = false;
            startError_.clear();
            configured_ = false;
            stopEvent_ = nullptr;
            info_ = {};
            info_.backend = kBackendId;
            info_.permission = kPermission;
        }
        stopRequested_.store(false, std::memory_order_release);
        active_.store(false, std::memory_order_release);
        callbacks_.store(0, std::memory_order_release);
        framesCaptured_.store(0, std::memory_order_release);
        silentFrames_.store(0, std::memory_order_release);
        discontinuities_.store(0, std::memory_order_release);

        try
        {
            worker_ = std::thread([this, endpointId] { workerMain(endpointId); });
        }
        catch (const std::exception& exception)
        {
            const std::string message = std::string("Could not create WASAPI capture thread: ")
                + exception.what();
            setInfoError(message);
            return NativeSystemAudioResult::failure(message);
        }

        std::unique_lock<std::mutex> lock(stateMutex_);
        stateCondition_.wait(lock, [this] { return setupComplete_; });
        const auto error = setupError_;
        const auto configured = configured_;
        lock.unlock();

        if (! configured)
        {
            stopImpl();
            return NativeSystemAudioResult::failure(error.empty()
                ? "WASAPI loopback stream configuration failed"
                : error);
        }
        return NativeSystemAudioResult::success();
    }

    NativeSystemAudioResult start() override
    {
        if (isCaptureThread())
            return active_.load(std::memory_order_acquire)
                ? NativeSystemAudioResult::success()
                : NativeSystemAudioResult::failure(
                    "WASAPI loopback cannot be started from its capture callback");

        const std::lock_guard<std::mutex> control(controlMutex_);

        std::unique_lock<std::mutex> lock(stateMutex_);
        if (active_.load(std::memory_order_acquire))
            return NativeSystemAudioResult::success();
        if (! configured_ || ! worker_.joinable())
        {
            const auto error = info_.error.empty()
                ? std::string("WASAPI loopback stream is not open")
                : info_.error;
            return NativeSystemAudioResult::failure(error);
        }

        if (! startRequested_)
        {
            startRequested_ = true;
            stateCondition_.notify_all();
        }
        stateCondition_.wait(lock, [this] { return startComplete_; });
        const auto error = ! startError_.empty() ? startError_ : info_.error;
        const auto started = active_.load(std::memory_order_acquire);
        lock.unlock();

        if (! started)
        {
            stopImpl();
            return NativeSystemAudioResult::failure(error.empty()
                ? "WASAPI loopback stream did not start"
                : error);
        }
        return NativeSystemAudioResult::success();
    }

    void stop() noexcept override
    {
        try
        {
            if (isCaptureThread())
            {
                // A thread cannot synchronously join itself. Request shutdown
                // without acquiring controlMutex_ so an external stop/open
                // waiting in join cannot deadlock with a reentrant callback.
                // The worker exits as soon as this callback returns.
                requestWorkerStop();
                return;
            }

            const std::lock_guard<std::mutex> control(controlMutex_);
            stopImpl();
        }
        catch (...)
        {
            // Destruction and repeated stop calls must never throw.
        }
    }

    NativeSystemAudioStreamInfo streamInfo() const override
    {
        const std::lock_guard<std::mutex> lock(stateMutex_);
        auto result = info_;
        result.active = active_.load(std::memory_order_acquire);
        result.callbacks = callbacks_.load(std::memory_order_acquire);
        result.framesCaptured = framesCaptured_.load(std::memory_order_acquire);
        result.silentFrames = silentFrames_.load(std::memory_order_acquire);
        result.discontinuities = discontinuities_.load(std::memory_order_acquire);
        if (result.error.empty() && result.endpointId.empty())
            result.error = enumerationError_;
        return result;
    }

private:
    bool isCaptureThread() const noexcept
    {
        const auto workerThreadId = workerThreadId_.load(std::memory_order_acquire);
        return workerThreadId != 0 && workerThreadId == GetCurrentThreadId();
    }

    void requestWorkerStop()
    {
        stopRequested_.store(true, std::memory_order_release);
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            if (stopEvent_ != nullptr)
                (void) SetEvent(stopEvent_);
        }
        stateCondition_.notify_all();
    }

    void recordEnumerationFailure(const std::string& message)
    {
        const std::lock_guard<std::mutex> lock(stateMutex_);
        enumerationError_ = message;
    }

    void clearEnumerationFailure()
    {
        const std::lock_guard<std::mutex> lock(stateMutex_);
        enumerationError_.clear();
    }

    void setInfoError(const std::string& message)
    {
        const std::lock_guard<std::mutex> lock(stateMutex_);
        info_.error = message;
    }

    void publishSetupFailure(const std::string& message)
    {
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            setupError_ = message;
            setupComplete_ = true;
            configured_ = false;
            info_.error = message;
        }
        stateCondition_.notify_all();
    }

    void publishStartFailure(const std::string& message)
    {
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            startError_ = message;
            startComplete_ = true;
            configured_ = false;
            info_.error = message;
        }
        active_.store(false, std::memory_order_release);
        stateCondition_.notify_all();
    }

    void publishRuntimeFailure(const std::string& message)
    {
        const std::lock_guard<std::mutex> lock(stateMutex_);
        info_.error = message;
    }

    void finalizeWorkerState() noexcept
    {
        active_.store(false, std::memory_order_release);
        try
        {
            {
                const std::lock_guard<std::mutex> lock(stateMutex_);
                stopEvent_ = nullptr;
                configured_ = false;
                if (startRequested_ && ! startComplete_)
                {
                    startError_ = info_.error.empty()
                        ? "WASAPI capture thread stopped before the stream started"
                        : info_.error;
                    startComplete_ = true;
                }
            }
            stateCondition_.notify_all();
        }
        catch (...)
        {
        }
    }

    void workerMain(const std::string& requestedEndpointId) noexcept
    {
        workerThreadId_.store(GetCurrentThreadId(), std::memory_order_release);
        try
        {
            workerMainImpl(requestedEndpointId);
        }
        catch (const std::exception& exception)
        {
            const std::string message = std::string("WASAPI capture thread failed: ") + exception.what();
            bool setupWasComplete = false;
            {
                const std::lock_guard<std::mutex> lock(stateMutex_);
                setupWasComplete = setupComplete_;
            }
            if (setupWasComplete)
                publishRuntimeFailure(message);
            else
                publishSetupFailure(message);
        }
        catch (...)
        {
            constexpr const char* message = "WASAPI capture thread failed with an unknown exception";
            bool setupWasComplete = false;
            {
                const std::lock_guard<std::mutex> lock(stateMutex_);
                setupWasComplete = setupComplete_;
            }
            if (setupWasComplete)
                publishRuntimeFailure(message);
            else
                publishSetupFailure(message);
        }
        finalizeWorkerState();
        workerThreadId_.store(0, std::memory_order_release);
    }

    void workerMainImpl(const std::string& requestedEndpointId)
    {
        ComApartment apartment;
        if (! apartment.isUsable())
        {
            publishSetupFailure(failureMessage("CoInitializeEx(COINIT_MULTITHREADED)",
                                               apartment.result()));
            return;
        }
        [[maybe_unused]] MmcssRegistration mmcssRegistration;

        ComPtr<IMMDeviceEnumerator> enumerator;
        auto status = CoCreateInstance(__uuidof(MMDeviceEnumerator),
                                       nullptr,
                                       CLSCTX_ALL,
                                       IID_PPV_ARGS(enumerator.GetAddressOf()));
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("CoCreateInstance(MMDeviceEnumerator)", status));
            return;
        }

        ComPtr<IMMDevice> device;
        if (requestedEndpointId.empty())
        {
            status = defaultRenderEndpoint(enumerator.Get(), device.GetAddressOf());
        }
        else
        {
            std::wstring wideId;
            if (! utf8ToWide(requestedEndpointId, wideId))
            {
                publishSetupFailure("The requested WASAPI endpoint ID is not valid UTF-8");
                return;
            }
            status = enumerator->GetDevice(wideId.c_str(), device.GetAddressOf());
        }
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage(requestedEndpointId.empty()
                                                   ? "IMMDeviceEnumerator::GetDefaultAudioEndpoint(eRender)"
                                                   : "IMMDeviceEnumerator::GetDevice(render endpoint)",
                                               status));
            return;
        }

        DWORD endpointState = 0;
        status = device->GetState(&endpointState);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IMMDevice::GetState", status));
            return;
        }
        if ((endpointState & DEVICE_STATE_ACTIVE) == 0)
        {
            publishSetupFailure(
                "The requested WASAPI render endpoint is not active; no microphone fallback was attempted");
            return;
        }

        ComPtr<IMMEndpoint> endpoint;
        status = device.As(&endpoint);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IMMDevice::QueryInterface(IMMEndpoint)", status));
            return;
        }
        EDataFlow dataFlow = eAll;
        status = endpoint->GetDataFlow(&dataFlow);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IMMEndpoint::GetDataFlow", status));
            return;
        }
        if (dataFlow != eRender)
        {
            publishSetupFailure(
                "The requested endpoint is not a WASAPI render endpoint; no microphone fallback was attempted");
            return;
        }

        std::string endpointId;
        status = deviceId(device.Get(), endpointId);
        if (FAILED(status) || endpointId.empty())
        {
            publishSetupFailure(FAILED(status)
                ? failureMessage("IMMDevice::GetId", status)
                : "WASAPI returned an empty render endpoint ID");
            return;
        }
        const auto endpointName = deviceFriendlyName(device.Get(), endpointId);

        ComPtr<IAudioClient> audioClient;
        status = device->Activate(__uuidof(IAudioClient),
                                  CLSCTX_ALL,
                                  nullptr,
                                  reinterpret_cast<void**>(audioClient.GetAddressOf()));
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IMMDevice::Activate(IAudioClient)", status));
            return;
        }

        WAVEFORMATEX* allocatedFormat = nullptr;
        status = audioClient->GetMixFormat(&allocatedFormat);
        UniqueWaveFormat waveFormat(allocatedFormat);
        if (FAILED(status) || waveFormat == nullptr)
        {
            publishSetupFailure(FAILED(status)
                ? failureMessage("IAudioClient::GetMixFormat", status)
                : "IAudioClient::GetMixFormat returned a null format");
            return;
        }

        ParsedMixFormat parsedFormat;
        std::string formatError;
        if (! parseMixFormat(waveFormat.get(), parsedFormat, formatError))
        {
            publishSetupFailure(formatError);
            return;
        }

        constexpr DWORD streamFlags = AUDCLNT_STREAMFLAGS_LOOPBACK
            | AUDCLNT_STREAMFLAGS_EVENTCALLBACK
            | AUDCLNT_STREAMFLAGS_NOPERSIST;
        status = audioClient->Initialize(AUDCLNT_SHAREMODE_SHARED,
                                         streamFlags,
                                         0,
                                         0,
                                         waveFormat.get(),
                                         nullptr);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IAudioClient::Initialize(shared loopback)",
                                               status,
                                               parsedFormat.description));
            return;
        }

        UniqueHandle captureEvent(CreateEventW(nullptr, FALSE, FALSE, nullptr));
        if (! captureEvent)
        {
            const auto eventError = GetLastError();
            publishSetupFailure(failureMessage("CreateEventW(capture event)",
                                               HRESULT_FROM_WIN32(eventError),
                                               parsedFormat.description));
            return;
        }
        UniqueHandle stopEvent(CreateEventW(nullptr, TRUE, FALSE, nullptr));
        if (! stopEvent)
        {
            const auto eventError = GetLastError();
            publishSetupFailure(failureMessage("CreateEventW(stop event)",
                                               HRESULT_FROM_WIN32(eventError),
                                               parsedFormat.description));
            return;
        }

        status = audioClient->SetEventHandle(captureEvent.get());
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IAudioClient::SetEventHandle",
                                               status,
                                               parsedFormat.description));
            return;
        }

        UINT32 bufferFrames = 0;
        status = audioClient->GetBufferSize(&bufferFrames);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IAudioClient::GetBufferSize",
                                               status,
                                               parsedFormat.description));
            return;
        }
        if (bufferFrames == 0 || bufferFrames > static_cast<UINT32>(std::numeric_limits<int>::max()))
        {
            publishSetupFailure("WASAPI returned an invalid loopback buffer size; mix format="
                                + parsedFormat.description);
            return;
        }
        const auto totalSamples = static_cast<std::uint64_t>(bufferFrames) * parsedFormat.channels;
        if (totalSamples > std::numeric_limits<std::size_t>::max() / sizeof(float))
        {
            publishSetupFailure("WASAPI loopback scratch buffer size overflow; mix format="
                                + parsedFormat.description);
            return;
        }

        REFERENCE_TIME streamLatency = 0;
        status = audioClient->GetStreamLatency(&streamLatency);
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IAudioClient::GetStreamLatency",
                                               status,
                                               parsedFormat.description));
            return;
        }

        ComPtr<IAudioCaptureClient> captureClient;
        status = audioClient->GetService(IID_PPV_ARGS(captureClient.GetAddressOf()));
        if (FAILED(status))
        {
            publishSetupFailure(failureMessage("IAudioClient::GetService(IAudioCaptureClient)",
                                               status,
                                               parsedFormat.description));
            return;
        }

        // These are the only packet-conversion allocations. From start()
        // until stop(), every captured packet reuses this planar storage.
        std::vector<float> planar(static_cast<std::size_t>(totalSamples), 0.0f);
        std::vector<const float*> channelPointers(parsedFormat.channels, nullptr);
        for (UINT32 channel = 0; channel < parsedFormat.channels; ++channel)
            channelPointers[channel] = planar.data() + static_cast<std::size_t>(channel) * bufferFrames;

        AudioCallback callback = nullptr;
        void* callbackContext = nullptr;
        const auto publishedStopEvent = stopEvent.get();
        [[maybe_unused]] auto clearPublishedStopEvent = makeScopeExit([this, publishedStopEvent] {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            if (stopEvent_ == publishedStopEvent)
                stopEvent_ = nullptr;
        });
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            callback = callback_;
            callbackContext = callbackContext_;
            stopEvent_ = stopEvent.get();
            info_.endpointId = endpointId;
            info_.endpointName = endpointName;
            info_.sampleRate = parsedFormat.sampleRate;
            info_.latencyMs = static_cast<double>(streamLatency) / 10000.0;
            info_.channels = static_cast<int>(parsedFormat.channels);
            info_.blockSize = static_cast<int>(bufferFrames);
            info_.error.clear();
            enumerationError_.clear();
            configured_ = true;
            setupComplete_ = true;
        }
        stateCondition_.notify_all();

        {
            std::unique_lock<std::mutex> lock(stateMutex_);
            stateCondition_.wait(lock, [this] {
                return startRequested_ || stopRequested_.load(std::memory_order_acquire);
            });
        }
        if (stopRequested_.load(std::memory_order_acquire))
            return;

        status = audioClient->Start();
        if (FAILED(status))
        {
            publishStartFailure(failureMessage("IAudioClient::Start",
                                               status,
                                               parsedFormat.description));
            return;
        }

        bool clientStarted = true;
        [[maybe_unused]] auto stopStartedClient = makeScopeExit([&audioClient, &clientStarted] {
            if (clientStarted)
                audioClient->Stop();
        });
        active_.store(true, std::memory_order_release);
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            startComplete_ = true;
            startError_.clear();
            info_.error.clear();
        }
        stateCondition_.notify_all();

        const HANDLE waitHandles[] { stopEvent.get(), captureEvent.get() };
        bool captureFailed = false;
        bool hasPreviousPacket = false;
        while (! stopRequested_.load(std::memory_order_acquire) && ! captureFailed)
        {
            const auto waitResult = WaitForMultipleObjects(static_cast<DWORD>(std::size(waitHandles)),
                                                           waitHandles,
                                                           FALSE,
                                                           INFINITE);
            if (waitResult == WAIT_OBJECT_0)
                break;
            if (waitResult != WAIT_OBJECT_0 + 1)
            {
                const auto waitError = waitResult == WAIT_FAILED ? GetLastError() : ERROR_INVALID_STATE;
                publishRuntimeFailure(failureMessage("WaitForMultipleObjects(WASAPI loopback)",
                                                     HRESULT_FROM_WIN32(waitError),
                                                     parsedFormat.description));
                break;
            }

            for (;;)
            {
                if (stopRequested_.load(std::memory_order_acquire))
                    break;

                UINT32 packetFrames = 0;
                status = captureClient->GetNextPacketSize(&packetFrames);
                if (FAILED(status))
                {
                    publishRuntimeFailure(failureMessage("IAudioCaptureClient::GetNextPacketSize",
                                                         status,
                                                         parsedFormat.description));
                    captureFailed = true;
                    break;
                }
                if (packetFrames == 0)
                    break;

                BYTE* packetData = nullptr;
                DWORD packetFlags = 0;
                UINT32 framesToRead = 0;
                status = captureClient->GetBuffer(&packetData,
                                                  &framesToRead,
                                                  &packetFlags,
                                                  nullptr,
                                                  nullptr);
                if (FAILED(status))
                {
                    publishRuntimeFailure(failureMessage("IAudioCaptureClient::GetBuffer",
                                                         status,
                                                         parsedFormat.description));
                    captureFailed = true;
                    break;
                }

                const bool packetIsDiscontinuous =
                    (packetFlags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0;
                const bool packetIsSilent = (packetFlags & AUDCLNT_BUFFERFLAGS_SILENT) != 0
                    || packetData == nullptr;

                if (framesToRead > bufferFrames)
                {
                    captureClient->ReleaseBuffer(framesToRead);
                    publishRuntimeFailure("WASAPI packet exceeded the preallocated loopback buffer; mix format="
                                          + parsedFormat.description);
                    captureFailed = true;
                    break;
                }

                convertPacket(packetData,
                              framesToRead,
                              packetFlags,
                              parsedFormat,
                              planar,
                              bufferFrames);

                status = captureClient->ReleaseBuffer(framesToRead);
                if (FAILED(status))
                {
                    publishRuntimeFailure(failureMessage("IAudioCaptureClient::ReleaseBuffer",
                                                         status,
                                                         parsedFormat.description));
                    captureFailed = true;
                    break;
                }

                // WASAPI can flag the first packet for the stream-start state
                // transition. With no prior packet, that is not an in-stream
                // gap. Every flagged packet after the first still counts.
                if (detail::shouldCountStreamDiscontinuity(hasPreviousPacket,
                                                           packetIsDiscontinuous))
                    discontinuities_.fetch_add(1, std::memory_order_relaxed);
                hasPreviousPacket = true;

                try
                {
                    callback(callbackContext,
                             channelPointers.data(),
                             static_cast<int>(parsedFormat.channels),
                             static_cast<int>(framesToRead),
                             parsedFormat.sampleRate);
                }
                catch (...)
                {
                    publishRuntimeFailure("WASAPI audio callback threw an exception; mix format="
                                          + parsedFormat.description);
                    captureFailed = true;
                    break;
                }
                callbacks_.fetch_add(1, std::memory_order_relaxed);
                framesCaptured_.fetch_add(framesToRead, std::memory_order_relaxed);
                if (packetIsSilent)
                    silentFrames_.fetch_add(framesToRead, std::memory_order_relaxed);
            }
        }

        active_.store(false, std::memory_order_release);
        if (clientStarted)
        {
            status = audioClient->Stop();
            clientStarted = false;
            if (FAILED(status) && ! captureFailed)
                publishRuntimeFailure(failureMessage("IAudioClient::Stop",
                                                     status,
                                                     parsedFormat.description));
        }
    }

    void stopImpl()
    {
        // Public lifecycle methods route capture-thread calls around this
        // synchronous path, so joining here cannot be a self-join.
        requestWorkerStop();
        if (worker_.joinable())
            worker_.join();
        workerThreadId_.store(0, std::memory_order_release);

        active_.store(false, std::memory_order_release);
        {
            const std::lock_guard<std::mutex> lock(stateMutex_);
            callback_ = nullptr;
            callbackContext_ = nullptr;
            configured_ = false;
            startRequested_ = false;
            startComplete_ = false;
            stopEvent_ = nullptr;
        }
    }

    mutable std::mutex controlMutex_;
    mutable std::mutex stateMutex_;
    std::condition_variable stateCondition_;
    std::thread worker_;
    std::atomic<DWORD> workerThreadId_ { 0 };

    AudioCallback callback_ = nullptr;
    void* callbackContext_ = nullptr;
    HANDLE stopEvent_ = nullptr; // owned and closed by the COM capture thread
    bool setupComplete_ = false;
    bool configured_ = false;
    std::string setupError_;
    bool startRequested_ = false;
    bool startComplete_ = false;
    std::string startError_;
    std::string enumerationError_;

    NativeSystemAudioStreamInfo info_;
    std::atomic<bool> stopRequested_ { true };
    std::atomic<bool> active_ { false };
    std::atomic<std::uint64_t> callbacks_ { 0 };
    std::atomic<std::uint64_t> framesCaptured_ { 0 };
    std::atomic<std::uint64_t> silentFrames_ { 0 };
    std::atomic<std::uint64_t> discontinuities_ { 0 };
};
} // namespace

std::unique_ptr<NativeSystemAudioCapture> createNativeSystemAudioCapture()
{
    return std::make_unique<WindowsWasapiLoopbackCapture>();
}
} // namespace strukture::audio
