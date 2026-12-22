// MacHost.h - what a show program needs from macOS that JUCE leaves out [0.65.0]. macOS only.

#pragma once

#include <juce_core/juce_core.h>

#include <functional>

namespace strukture::mac {

/** From here on macOS neither slows StruKture down behind other programs (App Nap) nor lets the Mac fall asleep by itself
 *  while it runs. The display may still go dark, and a closed lid still sleeps. Once, at the start. */
void keepRunning();

/** The page in `nsView` (a window's or component's NSView) keeps its full speed while other windows cover it: WebKit
 *  otherwise takes a covered page for a hidden one, stops its frames and slows its timers. False: no web view in there
 *  yet, or this WebKit has no such switch. */
bool keepPageRunning(void* nsView);

/** the program that opens `document` whose name starts with `name` ("TouchDesigner"), else one of that name in Applications; an
 *  empty File when there is none */
juce::File appFor(const juce::File& document, const juce::String& name);

/** opens `document` in `app`; `done` on the message thread with "" or the reason it did not start */
void openWith(const juce::File& app, const juce::File& document, std::function<void(const juce::String& error)> done);

} // namespace strukture::mac
