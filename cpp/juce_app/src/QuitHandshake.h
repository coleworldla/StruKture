// QuitHandshake.h — the window is closing [0.64.0]: the page is asked first, so work it has not saved yet is saved, or named
// in a box, before the app goes. The rules and the waits only; Main.cpp asks, shows the box and quits.

#pragma once

#include <juce_core/juce_core.h>

namespace strukture {

class QuitHandshake {
public:
    enum class Action {
        none,
        ask,       // send the page `app.quit` with token()
        quit,
        confirm,   // show the "Unsaved changes" box: title and text(), between openBox() and boxAnswered()
    };

    /** no word at all from the page (dead, busy, an interface from before 0.64): quit */
    static constexpr double kNoAnswerMs = 2000.0;
    /** the page said it is saving, and has not finished: ask the user */
    static constexpr double kSavingMs = 15000.0;

    /** the window is to close. While a request is under way another click changes nothing: no second box, no longer wait */
    Action requested(bool pageCanAnswer, double nowMs) {
        if (state != State::idle) return Action::none;
        if (! pageCanAnswer) return finish();
        ++currentToken;
        sinceMs = nowMs;
        state = State::asked;
        return Action::ask;
    }

    /** the page's appQuitAnswer(token, state, info): "working" once, then "clean" or "dirty". An answer to an earlier request
     *  is ignored */
    Action answered(int token, const juce::String& answer, const juce::var& info, double nowMs) {
        if (token != currentToken || (state != State::asked && state != State::saving)) return Action::none;
        if (answer == "clean") return finish();
        if (answer == "dirty") {
            const auto name = info.getProperty("name", juce::var()).toString().trim();
            const auto error = info.getProperty("error", juce::var()).toString().trim();
            question = (name.isNotEmpty() ? name.quoted() : juce::String("This show")) + " has changes that are not saved"
                     + (error.isNotEmpty() ? ": " + error : juce::String(".")) + "\nQuitting now loses them.";
            return ask();
        }
        if (answer == "working" && state == State::asked) {
            state = State::saving;
            sinceMs = nowMs;
        }
        return Action::none;
    }

    /** called a few times a second while waiting() */
    Action tick(double nowMs) {
        if (state == State::asked && nowMs - sinceMs >= kNoAnswerMs) return finish();
        if (state == State::saving && nowMs - sinceMs >= kSavingMs) {
            question = "The show is still being saved.\nQuitting now loses the changes that are not saved yet.";
            return ask();
        }
        return Action::none;
    }

    /** before any box about quitting opens, the questions about a running show too: false while another is open */
    bool openBox() {
        if (boxOpen) return false;
        return boxOpen = true;
    }
    /** the open box is answered. Keep Running, in whichever box, ends the request under way */
    void boxAnswered(bool quitting) {
        boxOpen = false;
        if (! quitting && state != State::quitting) state = State::idle;
    }
    /** a box is open, or the page is saving: closing the window again changes nothing */
    bool busy() const { return boxOpen || waiting(); }

    bool waiting() const { return state == State::asked || state == State::saving; }
    int token() const { return currentToken; }
    juce::String text() const { return question; }
    static constexpr const char* title = "Unsaved changes";
    static constexpr const char* quitLabel = "Quit Without Saving";
    static constexpr const char* keepLabel = "Keep Running";

private:
    enum class State { idle, asked, saving, confirming, quitting };
    Action finish() { state = State::quitting; return Action::quit; }
    /** behind another box there is no second one: the request is over, and that box's Quit asks the page again */
    Action ask() {
        state = boxOpen ? State::idle : State::confirming;
        return boxOpen ? Action::none : Action::confirm;
    }

    State state = State::idle;
    bool boxOpen = false;
    int currentToken = 0;
    double sinceMs = 0.0;
    juce::String question;
};

} // namespace strukture
