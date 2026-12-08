// StruKtureTCDevice.c — "StruKture TC Out", StruKture's own virtual audio cable for macOS [0.38.1].
//
// A Core Audio server plug-in (AudioServerPlugIn): one device with a 2-channel output stream and a 2-channel input
// stream joined by a ring buffer. What an app plays into "StruKture TC Out" (StruKture's LTC) is what another app
// records from it (a show-control app's LTC input) — on this Mac, silently, never through the speakers. It never
// offers itself as the default output, so installing it cannot take the system's sound away.
//
// The HAL loads it from /Library/Audio/Plug-Ins/HAL/StruKtureTC.driver (StruKture installs it there, with an admin
// prompt). Written from Apple's AudioServerPlugIn.h interface; no third-party code.

#include <CoreAudio/AudioServerPlugIn.h>
#include <mach/mach_time.h>
#include <pthread.h>
#include <stdint.h>
#include <string.h>

#define kDeviceName "StruKture TC Out"
#define kManufacturer "StruKture"
#define kDeviceUID "com.strukture.tcout.device"
#define kModelUID "com.strukture.tcout.model"

enum {
    kObjectID_PlugIn = kAudioObjectPlugInObject,
    kObjectID_Device = 2,
    kObjectID_Stream_Input = 3,
    kObjectID_Stream_Output = 4,
};

#define kChannels 2
#define kBytesPerFrame (kChannels * (UInt32) sizeof(Float32))
#define kRingFrames 16384u // also the zero time stamp period
static const Float64 kRates[] = { 44100.0, 48000.0, 88200.0, 96000.0 };
#define kRateCount ((UInt32) (sizeof(kRates) / sizeof(kRates[0])))

static pthread_mutex_t gStateMutex = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t gIOMutex = PTHREAD_MUTEX_INITIALIZER;
static AudioServerPlugInHostRef gHost = NULL;
static UInt32 gRefCount = 0;
static Float64 gSampleRate = 48000.0;
static UInt32 gIORunning = 0;
static Float64 gHostTicksPerFrame = 0.0;
static UInt64 gAnchorHostTime = 0;
static UInt64 gTimeStampCount = 0;
static Float32 gRing[kRingFrames * kChannels];
/** the sample time (+ 1) each ring slot holds */
static UInt64 gStamp[kRingFrames];

// ---------------------------------------------------------------------------------------------- the interface

static HRESULT TC_QueryInterface(void*, REFIID, LPVOID*);
static ULONG TC_AddRef(void*);
static ULONG TC_Release(void*);
static OSStatus TC_Initialize(AudioServerPlugInDriverRef, AudioServerPlugInHostRef);
static OSStatus TC_CreateDevice(AudioServerPlugInDriverRef, CFDictionaryRef, const AudioServerPlugInClientInfo*, AudioObjectID*);
static OSStatus TC_DestroyDevice(AudioServerPlugInDriverRef, AudioObjectID);
static OSStatus TC_AddDeviceClient(AudioServerPlugInDriverRef, AudioObjectID, const AudioServerPlugInClientInfo*);
static OSStatus TC_RemoveDeviceClient(AudioServerPlugInDriverRef, AudioObjectID, const AudioServerPlugInClientInfo*);
static OSStatus TC_PerformDeviceConfigurationChange(AudioServerPlugInDriverRef, AudioObjectID, UInt64, void*);
static OSStatus TC_AbortDeviceConfigurationChange(AudioServerPlugInDriverRef, AudioObjectID, UInt64, void*);
static Boolean TC_HasProperty(AudioServerPlugInDriverRef, AudioObjectID, pid_t, const AudioObjectPropertyAddress*);
static OSStatus TC_IsPropertySettable(AudioServerPlugInDriverRef, AudioObjectID, pid_t, const AudioObjectPropertyAddress*, Boolean*);
static OSStatus TC_GetPropertyDataSize(AudioServerPlugInDriverRef, AudioObjectID, pid_t, const AudioObjectPropertyAddress*, UInt32, const void*, UInt32*);
static OSStatus TC_GetPropertyData(AudioServerPlugInDriverRef, AudioObjectID, pid_t, const AudioObjectPropertyAddress*, UInt32, const void*, UInt32, UInt32*, void*);
static OSStatus TC_SetPropertyData(AudioServerPlugInDriverRef, AudioObjectID, pid_t, const AudioObjectPropertyAddress*, UInt32, const void*, UInt32, const void*);
static OSStatus TC_StartIO(AudioServerPlugInDriverRef, AudioObjectID, UInt32);
static OSStatus TC_StopIO(AudioServerPlugInDriverRef, AudioObjectID, UInt32);
static OSStatus TC_GetZeroTimeStamp(AudioServerPlugInDriverRef, AudioObjectID, UInt32, Float64*, UInt64*, UInt64*);
static OSStatus TC_WillDoIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32, Boolean*, Boolean*);
static OSStatus TC_BeginIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32, UInt32, const AudioServerPlugInIOCycleInfo*);
static OSStatus TC_DoIOOperation(AudioServerPlugInDriverRef, AudioObjectID, AudioObjectID, UInt32, UInt32, UInt32, const AudioServerPlugInIOCycleInfo*, void*, void*);
static OSStatus TC_EndIOOperation(AudioServerPlugInDriverRef, AudioObjectID, UInt32, UInt32, UInt32, const AudioServerPlugInIOCycleInfo*);

static AudioServerPlugInDriverInterface gInterface = {
    NULL,
    TC_QueryInterface, TC_AddRef, TC_Release,
    TC_Initialize, TC_CreateDevice, TC_DestroyDevice, TC_AddDeviceClient, TC_RemoveDeviceClient,
    TC_PerformDeviceConfigurationChange, TC_AbortDeviceConfigurationChange,
    TC_HasProperty, TC_IsPropertySettable, TC_GetPropertyDataSize, TC_GetPropertyData, TC_SetPropertyData,
    TC_StartIO, TC_StopIO, TC_GetZeroTimeStamp, TC_WillDoIOOperation, TC_BeginIOOperation, TC_DoIOOperation, TC_EndIOOperation,
};
static AudioServerPlugInDriverInterface* gInterfacePtr = &gInterface;
static AudioServerPlugInDriverRef gDriverRef = &gInterfacePtr;

// The factory named in Info.plist (CFPlugInFactories).
void* StruKtureTC_Create(CFAllocatorRef allocator, CFUUIDRef requestedTypeUUID) {
    (void) allocator;
    if (CFEqual(requestedTypeUUID, kAudioServerPlugInTypeUUID)) return gDriverRef;
    return NULL;
}

static HRESULT TC_QueryInterface(void* driver, REFIID iid, LPVOID* out) {
    if (driver != gDriverRef || out == NULL) return kAudioHardwareIllegalOperationError;
    CFUUIDRef requested = CFUUIDCreateFromUUIDBytes(NULL, iid);
    HRESULT result = E_NOINTERFACE;
    if (CFEqual(requested, IUnknownUUID) || CFEqual(requested, kAudioServerPlugInDriverInterfaceUUID)) {
        pthread_mutex_lock(&gStateMutex);
        ++gRefCount;
        pthread_mutex_unlock(&gStateMutex);
        *out = gDriverRef;
        result = S_OK;
    }
    CFRelease(requested);
    return result;
}

static ULONG TC_AddRef(void* driver) {
    if (driver != gDriverRef) return 0;
    pthread_mutex_lock(&gStateMutex);
    ULONG r = ++gRefCount;
    pthread_mutex_unlock(&gStateMutex);
    return r;
}

static ULONG TC_Release(void* driver) {
    if (driver != gDriverRef) return 0;
    pthread_mutex_lock(&gStateMutex);
    if (gRefCount > 0) --gRefCount;
    ULONG r = gRefCount;
    pthread_mutex_unlock(&gStateMutex);
    return r;
}

static OSStatus TC_Initialize(AudioServerPlugInDriverRef driver, AudioServerPlugInHostRef host) {
    if (driver != gDriverRef) return kAudioHardwareBadObjectError;
    gHost = host;
    struct mach_timebase_info tb;
    mach_timebase_info(&tb);
    gHostTicksPerFrame = ((Float64) tb.denom / (Float64) tb.numer) * 1.0e9 / gSampleRate;
    memset(gRing, 0, sizeof(gRing));
    return 0;
}

static OSStatus TC_CreateDevice(AudioServerPlugInDriverRef d, CFDictionaryRef desc, const AudioServerPlugInClientInfo* ci, AudioObjectID* out) {
    (void) d; (void) desc; (void) ci; (void) out;
    return kAudioHardwareUnsupportedOperationError;
}
static OSStatus TC_DestroyDevice(AudioServerPlugInDriverRef d, AudioObjectID id) { (void) d; (void) id; return kAudioHardwareUnsupportedOperationError; }
static OSStatus TC_AddDeviceClient(AudioServerPlugInDriverRef d, AudioObjectID id, const AudioServerPlugInClientInfo* ci) { (void) d; (void) ci; return id == kObjectID_Device ? 0 : kAudioHardwareBadObjectError; }
static OSStatus TC_RemoveDeviceClient(AudioServerPlugInDriverRef d, AudioObjectID id, const AudioServerPlugInClientInfo* ci) { (void) d; (void) ci; return id == kObjectID_Device ? 0 : kAudioHardwareBadObjectError; }

static OSStatus TC_PerformDeviceConfigurationChange(AudioServerPlugInDriverRef d, AudioObjectID id, UInt64 action, void* info) {
    (void) d; (void) info;
    if (id != kObjectID_Device) return kAudioHardwareBadObjectError;
    // the change request carries the new rate's index (see SetPropertyData)
    if (action >= kRateCount) return kAudioHardwareBadObjectError;
    pthread_mutex_lock(&gStateMutex);
    gSampleRate = kRates[action];
    struct mach_timebase_info tb;
    mach_timebase_info(&tb);
    gHostTicksPerFrame = ((Float64) tb.denom / (Float64) tb.numer) * 1.0e9 / gSampleRate;
    pthread_mutex_unlock(&gStateMutex);
    return 0;
}
static OSStatus TC_AbortDeviceConfigurationChange(AudioServerPlugInDriverRef d, AudioObjectID id, UInt64 a, void* i) { (void) d; (void) id; (void) a; (void) i; return 0; }

// ---------------------------------------------------------------------------------------------- properties

static Boolean isStream(AudioObjectID id) { return id == kObjectID_Stream_Input || id == kObjectID_Stream_Output; }

static Boolean TC_HasProperty(AudioServerPlugInDriverRef d, AudioObjectID id, pid_t pid, const AudioObjectPropertyAddress* a) {
    (void) d; (void) pid;
    if (a == NULL) return false;
    switch (id) {
        case kObjectID_PlugIn:
            switch (a->mSelector) {
                case kAudioObjectPropertyBaseClass: case kAudioObjectPropertyClass: case kAudioObjectPropertyOwner:
                case kAudioObjectPropertyManufacturer: case kAudioObjectPropertyOwnedObjects:
                case kAudioPlugInPropertyBoxList: case kAudioPlugInPropertyDeviceList:
                case kAudioPlugInPropertyTranslateUIDToDevice: case kAudioPlugInPropertyResourceBundle:
                    return true;
            }
            return false;
        case kObjectID_Device:
            switch (a->mSelector) {
                case kAudioObjectPropertyBaseClass: case kAudioObjectPropertyClass: case kAudioObjectPropertyOwner:
                case kAudioObjectPropertyName: case kAudioObjectPropertyManufacturer: case kAudioObjectPropertyOwnedObjects:
                case kAudioDevicePropertyDeviceUID: case kAudioDevicePropertyModelUID: case kAudioDevicePropertyTransportType:
                case kAudioDevicePropertyRelatedDevices: case kAudioDevicePropertyClockDomain: case kAudioDevicePropertyDeviceIsAlive:
                case kAudioDevicePropertyDeviceIsRunning: case kAudioDevicePropertyDeviceCanBeDefaultDevice:
                case kAudioDevicePropertyDeviceCanBeDefaultSystemDevice: case kAudioDevicePropertyLatency:
                case kAudioDevicePropertyStreams: case kAudioObjectPropertyControlList: case kAudioDevicePropertySafetyOffset:
                case kAudioDevicePropertyNominalSampleRate: case kAudioDevicePropertyAvailableNominalSampleRates:
                case kAudioDevicePropertyIsHidden: case kAudioDevicePropertyZeroTimeStampPeriod:
                case kAudioDevicePropertyPreferredChannelsForStereo: case kAudioDevicePropertyPreferredChannelLayout:
                    return true;
            }
            return false;
        case kObjectID_Stream_Input:
        case kObjectID_Stream_Output:
            switch (a->mSelector) {
                case kAudioObjectPropertyBaseClass: case kAudioObjectPropertyClass: case kAudioObjectPropertyOwner:
                case kAudioObjectPropertyName: case kAudioObjectPropertyOwnedObjects:
                case kAudioStreamPropertyIsActive: case kAudioStreamPropertyDirection: case kAudioStreamPropertyTerminalType:
                case kAudioStreamPropertyStartingChannel: case kAudioStreamPropertyLatency:
                case kAudioStreamPropertyVirtualFormat: case kAudioStreamPropertyPhysicalFormat:
                case kAudioStreamPropertyAvailableVirtualFormats: case kAudioStreamPropertyAvailablePhysicalFormats:
                    return true;
            }
            return false;
    }
    return false;
}

static OSStatus TC_IsPropertySettable(AudioServerPlugInDriverRef d, AudioObjectID id, pid_t pid, const AudioObjectPropertyAddress* a, Boolean* out) {
    if (!TC_HasProperty(d, id, pid, a) || out == NULL) return kAudioHardwareUnknownPropertyError;
    *out = (id == kObjectID_Device && a->mSelector == kAudioDevicePropertyNominalSampleRate)
        || (isStream(id) && (a->mSelector == kAudioStreamPropertyVirtualFormat || a->mSelector == kAudioStreamPropertyPhysicalFormat));
    return 0;
}

static void fillFormat(AudioStreamBasicDescription* f, Float64 rate) {
    memset(f, 0, sizeof(*f));
    f->mSampleRate = rate;
    f->mFormatID = kAudioFormatLinearPCM;
    f->mFormatFlags = kAudioFormatFlagIsFloat | kAudioFormatFlagsNativeEndian | kAudioFormatFlagIsPacked;
    f->mBytesPerPacket = kBytesPerFrame;
    f->mFramesPerPacket = 1;
    f->mBytesPerFrame = kBytesPerFrame;
    f->mChannelsPerFrame = kChannels;
    f->mBitsPerChannel = 32;
}

static UInt32 deviceStreamsFor(AudioObjectPropertyScope scope, AudioObjectID* out, UInt32 room) {
    UInt32 n = 0;
    if ((scope == kAudioObjectPropertyScopeGlobal || scope == kAudioObjectPropertyScopeInput) && n < room) out[n++] = kObjectID_Stream_Input;
    if ((scope == kAudioObjectPropertyScopeGlobal || scope == kAudioObjectPropertyScopeOutput) && n < room) out[n++] = kObjectID_Stream_Output;
    return n;
}

static UInt32 dataSize(AudioObjectID id, const AudioObjectPropertyAddress* a) {
    switch (a->mSelector) {
        case kAudioObjectPropertyBaseClass: case kAudioObjectPropertyClass: return sizeof(AudioClassID);
        case kAudioObjectPropertyOwner: return sizeof(AudioObjectID);
        case kAudioObjectPropertyName: case kAudioObjectPropertyManufacturer: case kAudioDevicePropertyDeviceUID:
        case kAudioDevicePropertyModelUID: case kAudioPlugInPropertyResourceBundle: return sizeof(CFStringRef);
        case kAudioPlugInPropertyBoxList: case kAudioObjectPropertyControlList: return 0;
    }
    if (id == kObjectID_PlugIn) {
        switch (a->mSelector) {
            case kAudioObjectPropertyOwnedObjects: case kAudioPlugInPropertyDeviceList: return sizeof(AudioObjectID);
            case kAudioPlugInPropertyTranslateUIDToDevice: return sizeof(AudioObjectID);
        }
    }
    if (id == kObjectID_Device) {
        AudioObjectID tmp[2];
        switch (a->mSelector) {
            case kAudioObjectPropertyOwnedObjects: case kAudioDevicePropertyStreams:
                return deviceStreamsFor(a->mScope, tmp, 2) * (UInt32) sizeof(AudioObjectID);
            case kAudioDevicePropertyRelatedDevices: return sizeof(AudioObjectID);
            case kAudioDevicePropertyTransportType: case kAudioDevicePropertyClockDomain: case kAudioDevicePropertyDeviceIsAlive:
            case kAudioDevicePropertyDeviceIsRunning: case kAudioDevicePropertyDeviceCanBeDefaultDevice:
            case kAudioDevicePropertyDeviceCanBeDefaultSystemDevice: case kAudioDevicePropertyLatency:
            case kAudioDevicePropertySafetyOffset: case kAudioDevicePropertyIsHidden: case kAudioDevicePropertyZeroTimeStampPeriod:
                return sizeof(UInt32);
            case kAudioDevicePropertyNominalSampleRate: return sizeof(Float64);
            case kAudioDevicePropertyAvailableNominalSampleRates: return kRateCount * (UInt32) sizeof(AudioValueRange);
            case kAudioDevicePropertyPreferredChannelsForStereo: return 2 * sizeof(UInt32);
            case kAudioDevicePropertyPreferredChannelLayout: return (UInt32) (offsetof(AudioChannelLayout, mChannelDescriptions) + kChannels * sizeof(AudioChannelDescription));
        }
    }
    if (isStream(id)) {
        switch (a->mSelector) {
            case kAudioObjectPropertyOwnedObjects: return 0;
            case kAudioStreamPropertyIsActive: case kAudioStreamPropertyDirection: case kAudioStreamPropertyTerminalType:
            case kAudioStreamPropertyStartingChannel: case kAudioStreamPropertyLatency: return sizeof(UInt32);
            case kAudioStreamPropertyVirtualFormat: case kAudioStreamPropertyPhysicalFormat: return sizeof(AudioStreamBasicDescription);
            case kAudioStreamPropertyAvailableVirtualFormats: case kAudioStreamPropertyAvailablePhysicalFormats:
                return kRateCount * (UInt32) sizeof(AudioStreamRangedDescription);
        }
    }
    return 0;
}

static OSStatus TC_GetPropertyDataSize(AudioServerPlugInDriverRef d, AudioObjectID id, pid_t pid, const AudioObjectPropertyAddress* a, UInt32 qs, const void* q, UInt32* out) {
    (void) qs; (void) q;
    if (!TC_HasProperty(d, id, pid, a) || out == NULL) return kAudioHardwareUnknownPropertyError;
    *out = dataSize(id, a);
    return 0;
}

#define PUT(T, v) do { if (size < sizeof(T)) return kAudioHardwareBadPropertySizeError; *(T*) out = (v); *outSize = sizeof(T); return 0; } while (0)

static OSStatus TC_GetPropertyData(AudioServerPlugInDriverRef d, AudioObjectID id, pid_t pid, const AudioObjectPropertyAddress* a,
                                   UInt32 qs, const void* q, UInt32 size, UInt32* outSize, void* out) {
    if (!TC_HasProperty(d, id, pid, a) || outSize == NULL || (out == NULL && size > 0)) return kAudioHardwareUnknownPropertyError;
    *outSize = 0;
    if (id == kObjectID_PlugIn) {
        switch (a->mSelector) {
            case kAudioObjectPropertyBaseClass: PUT(AudioClassID, kAudioObjectClassID);
            case kAudioObjectPropertyClass: PUT(AudioClassID, kAudioPlugInClassID);
            case kAudioObjectPropertyOwner: PUT(AudioObjectID, kAudioObjectUnknown);
            case kAudioObjectPropertyManufacturer: PUT(CFStringRef, CFSTR(kManufacturer));
            case kAudioObjectPropertyOwnedObjects: case kAudioPlugInPropertyDeviceList:
                if (size >= sizeof(AudioObjectID)) { *(AudioObjectID*) out = kObjectID_Device; *outSize = sizeof(AudioObjectID); }
                return 0;
            case kAudioPlugInPropertyBoxList: return 0;
            case kAudioPlugInPropertyTranslateUIDToDevice: {
                if (qs != sizeof(CFStringRef) || q == NULL) return kAudioHardwareBadPropertySizeError;
                CFStringRef uid = *(const CFStringRef*) q;
                PUT(AudioObjectID, (uid && CFStringCompare(uid, CFSTR(kDeviceUID), 0) == kCFCompareEqualTo) ? kObjectID_Device : kAudioObjectUnknown);
            }
            case kAudioPlugInPropertyResourceBundle: PUT(CFStringRef, CFSTR(""));
        }
        return kAudioHardwareUnknownPropertyError;
    }
    if (id == kObjectID_Device) {
        switch (a->mSelector) {
            case kAudioObjectPropertyBaseClass: PUT(AudioClassID, kAudioObjectClassID);
            case kAudioObjectPropertyClass: PUT(AudioClassID, kAudioDeviceClassID);
            case kAudioObjectPropertyOwner: PUT(AudioObjectID, kObjectID_PlugIn);
            case kAudioObjectPropertyName: PUT(CFStringRef, CFSTR(kDeviceName));
            case kAudioObjectPropertyManufacturer: PUT(CFStringRef, CFSTR(kManufacturer));
            case kAudioDevicePropertyDeviceUID: PUT(CFStringRef, CFSTR(kDeviceUID));
            case kAudioDevicePropertyModelUID: PUT(CFStringRef, CFSTR(kModelUID));
            case kAudioObjectPropertyOwnedObjects: case kAudioDevicePropertyStreams: {
                AudioObjectID ids[2];
                UInt32 n = deviceStreamsFor(a->mScope, ids, 2);
                UInt32 fit = size / (UInt32) sizeof(AudioObjectID);
                if (fit < n) n = fit;
                memcpy(out, ids, n * sizeof(AudioObjectID));
                *outSize = n * (UInt32) sizeof(AudioObjectID);
                return 0;
            }
            case kAudioObjectPropertyControlList: return 0;
            case kAudioDevicePropertyTransportType: PUT(UInt32, kAudioDeviceTransportTypeVirtual);
            case kAudioDevicePropertyRelatedDevices: PUT(AudioObjectID, kObjectID_Device);
            case kAudioDevicePropertyClockDomain: PUT(UInt32, 0);
            case kAudioDevicePropertyDeviceIsAlive: PUT(UInt32, 1);
            case kAudioDevicePropertyDeviceIsRunning: {
                pthread_mutex_lock(&gStateMutex);
                UInt32 running = gIORunning > 0;
                pthread_mutex_unlock(&gStateMutex);
                PUT(UInt32, running);
            }
            // never the default: installing a timecode cable must not take the Mac's sound away
            case kAudioDevicePropertyDeviceCanBeDefaultDevice: PUT(UInt32, 0);
            case kAudioDevicePropertyDeviceCanBeDefaultSystemDevice: PUT(UInt32, 0);
            case kAudioDevicePropertyLatency: PUT(UInt32, 0);
            case kAudioDevicePropertySafetyOffset: PUT(UInt32, 0);
            case kAudioDevicePropertyIsHidden: PUT(UInt32, 0);
            case kAudioDevicePropertyZeroTimeStampPeriod: PUT(UInt32, kRingFrames);
            case kAudioDevicePropertyNominalSampleRate: {
                pthread_mutex_lock(&gStateMutex);
                Float64 r = gSampleRate;
                pthread_mutex_unlock(&gStateMutex);
                PUT(Float64, r);
            }
            case kAudioDevicePropertyAvailableNominalSampleRates: {
                UInt32 n = size / (UInt32) sizeof(AudioValueRange);
                if (n > kRateCount) n = kRateCount;
                AudioValueRange* r = (AudioValueRange*) out;
                for (UInt32 i = 0; i < n; ++i) { r[i].mMinimum = kRates[i]; r[i].mMaximum = kRates[i]; }
                *outSize = n * (UInt32) sizeof(AudioValueRange);
                return 0;
            }
            case kAudioDevicePropertyPreferredChannelsForStereo: {
                if (size < 2 * sizeof(UInt32)) return kAudioHardwareBadPropertySizeError;
                ((UInt32*) out)[0] = 1; ((UInt32*) out)[1] = 2;
                *outSize = 2 * sizeof(UInt32);
                return 0;
            }
            case kAudioDevicePropertyPreferredChannelLayout: {
                UInt32 need = (UInt32) (offsetof(AudioChannelLayout, mChannelDescriptions) + kChannels * sizeof(AudioChannelDescription));
                if (size < need) return kAudioHardwareBadPropertySizeError;
                AudioChannelLayout* l = (AudioChannelLayout*) out;
                memset(l, 0, need);
                l->mChannelLayoutTag = kAudioChannelLayoutTag_UseChannelDescriptions;
                l->mNumberChannelDescriptions = kChannels;
                for (UInt32 i = 0; i < kChannels; ++i) l->mChannelDescriptions[i].mChannelLabel = kAudioChannelLabel_Left + i;
                *outSize = need;
                return 0;
            }
        }
        return kAudioHardwareUnknownPropertyError;
    }
    if (isStream(id)) {
        const Boolean input = id == kObjectID_Stream_Input;
        switch (a->mSelector) {
            case kAudioObjectPropertyBaseClass: PUT(AudioClassID, kAudioObjectClassID);
            case kAudioObjectPropertyClass: PUT(AudioClassID, kAudioStreamClassID);
            case kAudioObjectPropertyOwner: PUT(AudioObjectID, kObjectID_Device);
            case kAudioObjectPropertyName: PUT(CFStringRef, input ? CFSTR("StruKture TC In") : CFSTR("StruKture TC Out"));
            case kAudioObjectPropertyOwnedObjects: return 0;
            case kAudioStreamPropertyIsActive: PUT(UInt32, 1);
            case kAudioStreamPropertyDirection: PUT(UInt32, input ? 1 : 0);
            case kAudioStreamPropertyTerminalType: PUT(UInt32, input ? kAudioStreamTerminalTypeLine : kAudioStreamTerminalTypeLine);
            case kAudioStreamPropertyStartingChannel: PUT(UInt32, 1);
            case kAudioStreamPropertyLatency: PUT(UInt32, 0);
            case kAudioStreamPropertyVirtualFormat: case kAudioStreamPropertyPhysicalFormat: {
                if (size < sizeof(AudioStreamBasicDescription)) return kAudioHardwareBadPropertySizeError;
                pthread_mutex_lock(&gStateMutex);
                fillFormat((AudioStreamBasicDescription*) out, gSampleRate);
                pthread_mutex_unlock(&gStateMutex);
                *outSize = sizeof(AudioStreamBasicDescription);
                return 0;
            }
            case kAudioStreamPropertyAvailableVirtualFormats: case kAudioStreamPropertyAvailablePhysicalFormats: {
                UInt32 n = size / (UInt32) sizeof(AudioStreamRangedDescription);
                if (n > kRateCount) n = kRateCount;
                AudioStreamRangedDescription* r = (AudioStreamRangedDescription*) out;
                for (UInt32 i = 0; i < n; ++i) {
                    fillFormat(&r[i].mFormat, kRates[i]);
                    r[i].mSampleRateRange.mMinimum = kRates[i];
                    r[i].mSampleRateRange.mMaximum = kRates[i];
                }
                *outSize = n * (UInt32) sizeof(AudioStreamRangedDescription);
                return 0;
            }
        }
        return kAudioHardwareUnknownPropertyError;
    }
    return kAudioHardwareBadObjectError;
}

static OSStatus requestRate(Float64 rate) {
    UInt32 index = kRateCount;
    for (UInt32 i = 0; i < kRateCount; ++i) if (rate == kRates[i]) index = i;
    if (index == kRateCount) return kAudioHardwareIllegalOperationError;
    pthread_mutex_lock(&gStateMutex);
    Float64 current = gSampleRate;
    pthread_mutex_unlock(&gStateMutex);
    if (rate == current) return 0;
    // the host runs the change when it is safe (PerformDeviceConfigurationChange), the index as the action
    if (gHost) gHost->RequestDeviceConfigurationChange(gHost, kObjectID_Device, index, NULL);
    return 0;
}

static OSStatus TC_SetPropertyData(AudioServerPlugInDriverRef d, AudioObjectID id, pid_t pid, const AudioObjectPropertyAddress* a,
                                   UInt32 qs, const void* q, UInt32 size, const void* data) {
    (void) qs; (void) q;
    Boolean settable = false;
    if (TC_IsPropertySettable(d, id, pid, a, &settable) != 0 || !settable || data == NULL) return kAudioHardwareUnknownPropertyError;
    if (id == kObjectID_Device && a->mSelector == kAudioDevicePropertyNominalSampleRate) {
        if (size < sizeof(Float64)) return kAudioHardwareBadPropertySizeError;
        return requestRate(*(const Float64*) data);
    }
    if (isStream(id)) {
        if (size < sizeof(AudioStreamBasicDescription)) return kAudioHardwareBadPropertySizeError;
        const AudioStreamBasicDescription* f = (const AudioStreamBasicDescription*) data;
        if (f->mFormatID != kAudioFormatLinearPCM || f->mChannelsPerFrame != kChannels || f->mBitsPerChannel != 32) return kAudioDeviceUnsupportedFormatError;
        return requestRate(f->mSampleRate);
    }
    return kAudioHardwareUnknownPropertyError;
}

// ---------------------------------------------------------------------------------------------- IO

static OSStatus TC_StartIO(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 client) {
    (void) d; (void) client;
    if (id != kObjectID_Device) return kAudioHardwareBadObjectError;
    pthread_mutex_lock(&gStateMutex);
    if (gIORunning++ == 0) {
        gTimeStampCount = 0;
        gAnchorHostTime = mach_absolute_time();
        memset(gRing, 0, sizeof(gRing));
        memset(gStamp, 0, sizeof(gStamp));
    }
    pthread_mutex_unlock(&gStateMutex);
    return 0;
}

static OSStatus TC_StopIO(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 client) {
    (void) d; (void) client;
    if (id != kObjectID_Device) return kAudioHardwareBadObjectError;
    pthread_mutex_lock(&gStateMutex);
    if (gIORunning > 0) --gIORunning;
    pthread_mutex_unlock(&gStateMutex);
    return 0;
}

static OSStatus TC_GetZeroTimeStamp(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 client, Float64* sampleTime, UInt64* hostTime, UInt64* seed) {
    (void) d; (void) client;
    if (id != kObjectID_Device) return kAudioHardwareBadObjectError;
    pthread_mutex_lock(&gIOMutex);
    const UInt64 now = mach_absolute_time();
    const Float64 ticksPerRing = gHostTicksPerFrame * (Float64) kRingFrames;
    const UInt64 next = gAnchorHostTime + (UInt64) ((Float64) (gTimeStampCount + 1) * ticksPerRing);
    if (next <= now) ++gTimeStampCount;
    *sampleTime = (Float64) (gTimeStampCount * kRingFrames);
    *hostTime = gAnchorHostTime + (UInt64) ((Float64) gTimeStampCount * ticksPerRing);
    *seed = 1;
    pthread_mutex_unlock(&gIOMutex);
    return 0;
}

static OSStatus TC_WillDoIOOperation(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 client, UInt32 op, Boolean* will, Boolean* inPlace) {
    (void) d; (void) client;
    if (id != kObjectID_Device) return kAudioHardwareBadObjectError;
    const Boolean ours = op == kAudioServerPlugInIOOperationReadInput || op == kAudioServerPlugInIOOperationWriteMix;
    if (will) *will = ours;
    if (inPlace) *inPlace = true;
    return 0;
}

static OSStatus TC_BeginIOOperation(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 c, UInt32 op, UInt32 n, const AudioServerPlugInIOCycleInfo* i) {
    (void) d; (void) c; (void) op; (void) n; (void) i;
    return id == kObjectID_Device ? 0 : kAudioHardwareBadObjectError;
}
static OSStatus TC_EndIOOperation(AudioServerPlugInDriverRef d, AudioObjectID id, UInt32 c, UInt32 op, UInt32 n, const AudioServerPlugInIOCycleInfo* i) {
    (void) d; (void) c; (void) op; (void) n; (void) i;
    return id == kObjectID_Device ? 0 : kAudioHardwareBadObjectError;
}

// What was played at sample time t is recorded at sample time t: the ring is indexed by the device's sample clock and
// every slot remembers the sample time it holds, so a recorder only ever reads that moment's audio — a stopped player
// leaves silence, never a lap-old fragment of timecode — and the HAL's one mixed WriteMix a cycle overwrites a lap ago.
static OSStatus TC_DoIOOperation(AudioServerPlugInDriverRef d, AudioObjectID id, AudioObjectID stream, UInt32 client, UInt32 op,
                                 UInt32 frames, const AudioServerPlugInIOCycleInfo* info, void* main, void* secondary) {
    (void) d; (void) client; (void) secondary;
    if (id != kObjectID_Device || main == NULL || info == NULL) return kAudioHardwareBadObjectError;
    Float32* buf = (Float32*) main;
    if (op == kAudioServerPlugInIOOperationWriteMix && stream == kObjectID_Stream_Output) {
        const UInt64 at = (UInt64) info->mOutputTime.mSampleTime;
        for (UInt32 f = 0; f < frames; ++f) {
            const UInt32 r = (UInt32) ((at + f) % kRingFrames);
            gStamp[r] = at + f + 1; // + 1: a zeroed stamp is never a written one
            for (UInt32 c = 0; c < kChannels; ++c) gRing[r * kChannels + c] = buf[f * kChannels + c];
        }
    } else if (op == kAudioServerPlugInIOOperationReadInput && stream == kObjectID_Stream_Input) {
        const UInt64 at = (UInt64) info->mInputTime.mSampleTime;
        for (UInt32 f = 0; f < frames; ++f) {
            const UInt32 r = (UInt32) ((at + f) % kRingFrames);
            const Boolean fresh = gStamp[r] == at + f + 1;
            for (UInt32 c = 0; c < kChannels; ++c) buf[f * kChannels + c] = fresh ? gRing[r * kChannels + c] : 0.0f;
        }
    }
    return 0;
}
