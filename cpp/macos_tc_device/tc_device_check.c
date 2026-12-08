// tc_device_check — is "StruKture TC Out" installed and does it carry audio from its output to its input?
// Finds the device, checks it has a 2-channel output and input and never offers itself as the default, then plays a
// known sequence into it for two seconds and finds that exact sequence in what its input records. Exit 0 = all good.
#include <CoreAudio/CoreAudio.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <math.h>

static int failures = 0;
#define CHECK(cond, msg) do { if (cond) printf("ok   %s\n", msg); else { printf("FAIL %s\n", msg); ++failures; } } while (0)

static AudioObjectID findDevice(const char* want) {
    AudioObjectPropertyAddress a = { kAudioHardwarePropertyDevices, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(kAudioObjectSystemObject, &a, 0, NULL, &size) != 0) return 0;
    UInt32 n = size / sizeof(AudioObjectID);
    AudioObjectID* ids = calloc(n, sizeof(AudioObjectID));
    AudioObjectGetPropertyData(kAudioObjectSystemObject, &a, 0, NULL, &size, ids);
    AudioObjectID found = 0;
    for (UInt32 i = 0; i < n; ++i) {
        CFStringRef name = NULL;
        UInt32 s = sizeof(name);
        AudioObjectPropertyAddress na = { kAudioObjectPropertyName, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
        if (AudioObjectGetPropertyData(ids[i], &na, 0, NULL, &s, &name) == 0 && name) {
            char buf[256] = { 0 };
            CFStringGetCString(name, buf, sizeof(buf), kCFStringEncodingUTF8);
            printf("     device %u: %s\n", ids[i], buf);
            if (strcmp(buf, want) == 0) found = ids[i];
            CFRelease(name);
        }
    }
    free(ids);
    return found;
}

static UInt32 channels(AudioObjectID dev, AudioObjectPropertyScope scope) {
    AudioObjectPropertyAddress a = { kAudioDevicePropertyStreamConfiguration, scope, kAudioObjectPropertyElementMain };
    UInt32 size = 0;
    if (AudioObjectGetPropertyDataSize(dev, &a, 0, NULL, &size) != 0) return 0;
    AudioBufferList* l = malloc(size);
    UInt32 n = 0;
    if (AudioObjectGetPropertyData(dev, &a, 0, NULL, &size, l) == 0)
        for (UInt32 i = 0; i < l->mNumberBuffers; ++i) n += l->mBuffers[i].mNumberChannels;
    free(l);
    return n;
}

static UInt32 u32(AudioObjectID dev, AudioObjectPropertySelector sel, AudioObjectPropertyScope scope) {
    AudioObjectPropertyAddress a = { sel, scope, kAudioObjectPropertyElementMain };
    UInt32 v = 0xFFFFFFFF, s = sizeof(v);
    AudioObjectGetPropertyData(dev, &a, 0, NULL, &s, &v);
    return v;
}

// the played sequence: frame k carries a value only k gives (within a ring lap), the same on both channels
static float valueOf(unsigned long long k) { return (float) ((k * 7919ULL) % 20011ULL) / 20011.0f - 0.5f; }

#define CAPTURE (48000 * 3)
static unsigned long long played = 0;
static float captured[CAPTURE];
static unsigned long capturedN = 0;
static int playing = 1;

static OSStatus io(AudioObjectID dev, const AudioTimeStamp* now, const AudioBufferList* in, const AudioTimeStamp* inTime,
                   AudioBufferList* out, const AudioTimeStamp* outTime, void* ctx) {
    (void) dev; (void) now; (void) inTime; (void) outTime; (void) ctx;
    if (out && out->mNumberBuffers > 0) {
        float* o = (float*) out->mBuffers[0].mData;
        UInt32 ch = out->mBuffers[0].mNumberChannels;
        UInt32 frames = out->mBuffers[0].mDataByteSize / (ch * sizeof(float));
        for (UInt32 f = 0; f < frames; ++f) {
            float v = playing ? valueOf(played++) : 0.0f;
            for (UInt32 c = 0; c < ch; ++c) o[f * ch + c] = v;
        }
    }
    if (in && in->mNumberBuffers > 0) {
        const float* i = (const float*) in->mBuffers[0].mData;
        UInt32 ch = in->mBuffers[0].mNumberChannels;
        UInt32 frames = in->mBuffers[0].mDataByteSize / (ch * sizeof(float));
        for (UInt32 f = 0; f < frames && capturedN < CAPTURE; ++f) captured[capturedN++] = i[f * ch];
    }
    return 0;
}

int main(void) {
    printf("looking for \"StruKture TC Out\"\n");
    AudioObjectID dev = 0;
    for (int tries = 0; tries < 30 && !dev; ++tries) { dev = findDevice("StruKture TC Out"); if (!dev) sleep(1); }
    CHECK(dev != 0, "the HAL lists StruKture TC Out");
    if (!dev) return 1;
    CHECK(channels(dev, kAudioObjectPropertyScopeOutput) == 2, "it has a 2-channel output");
    CHECK(channels(dev, kAudioObjectPropertyScopeInput) == 2, "it has a 2-channel input");
    CHECK(u32(dev, kAudioDevicePropertyDeviceCanBeDefaultDevice, kAudioObjectPropertyScopeOutput) == 0, "it never offers itself as the default output");
    CHECK(u32(dev, kAudioDevicePropertyTransportType, kAudioObjectPropertyScopeGlobal) == kAudioDeviceTransportTypeVirtual, "it is a virtual device");

    Float64 rate = 48000.0;
    AudioObjectPropertyAddress ra = { kAudioDevicePropertyNominalSampleRate, kAudioObjectPropertyScopeGlobal, kAudioObjectPropertyElementMain };
    AudioObjectSetPropertyData(dev, &ra, 0, NULL, sizeof(rate), &rate);
    usleep(300000);

    AudioDeviceIOProcID proc = NULL;
    CHECK(AudioDeviceCreateIOProcID(dev, io, NULL, &proc) == 0, "an app opens it");
    CHECK(AudioDeviceStart(dev, proc) == 0, "and starts playing into it and recording from it");
    sleep(2);
    playing = 0; // then silence: what it records must go silent too, no stale lap
    sleep(1);
    AudioDeviceStop(dev, proc);
    AudioDeviceDestroyIOProcID(dev, proc);
    printf("     played %llu frames, recorded %lu\n", played, capturedN);

    // the sequence repeats every 20011 frames and a value names its frame within the lap: look the first recorded
    // value up, then check the recording frame for frame from there until it goes silent
    static long lapOf[20011];
    for (int m = 0; m < 20011; ++m) lapOf[m] = -1;
    for (unsigned long long k = 0; k < 20011; ++k) lapOf[(k * 7919ULL) % 20011ULL] = (long) k;
    long start = -1;
    unsigned long long k0 = 0;
    for (unsigned long i = 0; i + 8 < capturedN && start < 0; ++i) {
        if (captured[i] == 0.0f) continue;
        const long m = lroundf((captured[i] + 0.5f) * 20011.0f);
        if (m < 0 || m >= 20011 || lapOf[m] < 0) continue;
        const unsigned long long k = (unsigned long long) lapOf[m];
        int run = captured[i] == valueOf(k);
        for (int j = 1; j < 8 && run; ++j) run = captured[i + j] == valueOf(k + j);
        if (run) { start = (long) i; k0 = k; }
    }
    CHECK(start >= 0, "what it records is what was played into it");
    if (start >= 0) {
        unsigned long matched = 0, mismatched = 0, i = (unsigned long) start;
        unsigned long long k = k0;
        for (; i < capturedN && captured[i] != 0.0f; ++i, ++k) { if (captured[i] == valueOf(k)) ++matched; else ++mismatched; }
        printf("     from frame %ld of the recording: %lu frames match the played sequence, %lu do not\n", start, matched, mismatched);
        CHECK(matched > 60000 && mismatched == 0, "frame for frame, no drop-outs");
        unsigned long stray = 0;
        for (; i < capturedN; ++i) if (captured[i] != 0.0f) ++stray;
        CHECK(stray == 0, "when the player stops, the recording goes silent (no stale lap)");
    }
    printf(failures ? "\n%d check(s) failed\n" : "\nStruKture TC Out works\n", failures);
    return failures ? 1 : 0;
}
