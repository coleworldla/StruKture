#pragma once

#include <juce_audio_formats/juce_audio_formats.h>
#include <juce_core/juce_core.h>

#include <atomic>
#include <memory>
#include <thread>

class NativeAudioAnalyzer {
public:
    NativeAudioAnalyzer();
    ~NativeAudioAnalyzer();

    juce::String startAnalysis(const juce::File& audioFile, const juce::var& options);
    juce::var getStatus(const juce::String& jobId) const;
    juce::var cancel(const juce::String& jobId);
    juce::File getAudioFileForJob(const juce::String& jobId) const;

private:
    struct Job {
        juce::String id;
        juce::File audioFile;
        mutable juce::CriticalSection lock;
        std::atomic_bool cancelRequested { false };
        std::thread worker;
        juce::String state { "queued" };
        juce::String message { "Queued" };
        double progress01 = 0.0;
        juce::var result;
    };

    mutable juce::CriticalSection jobsLock;
    juce::OwnedArray<Job> jobs;
    juce::AudioFormatManager formatManager;
    std::atomic<uint64_t> nextJobSerial { 1 };

    Job* findJob(const juce::String& jobId) const;
    void runJob(Job& job, juce::var options);
    void setProgress(Job& job, const juce::String& state, double progress01, const juce::String& message);

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(NativeAudioAnalyzer)
};
