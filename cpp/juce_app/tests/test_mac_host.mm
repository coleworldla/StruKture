// test_mac_host.mm - what MacHost asks of macOS is still there [0.65.0]: the switch that keeps a covered page at full
// speed is WebKit's own, so a macOS that drops it must fail here and not in a show.

#include "MacHost.h"

#include <juce_events/juce_events.h>

#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

#include <iostream>

using namespace juce;

namespace {
int failures = 0;
void check(bool ok, const char* what) { if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; } }
}

int main() {
    @autoreleasepool {
        [NSApplication sharedApplication];
        MessageManager::getInstance();
        namespace mac = strukture::mac;

        NSView* outer = [[NSView alloc] initWithFrame: NSMakeRect(0, 0, 100, 100)];
        NSView* inner = [[NSView alloc] initWithFrame: NSMakeRect(0, 0, 100, 100)];
        [outer addSubview: inner];
        check(! mac::keepPageRunning(outer), "no web view yet: it says so");
        [inner addSubview: [[WKWebView alloc] initWithFrame: NSMakeRect(0, 0, 100, 100)]];
        check(mac::keepPageRunning(outer), "a page behind other windows can be kept at full speed");

        const auto folder = File::getSpecialLocation(File::tempDirectory).getChildFile("strukture mac host test " + Uuid().toString().substring(0, 6));
        const auto note = folder.getChildFile("a note.txt");
        folder.createDirectory();
        note.replaceWithText("x");
        check(mac::appFor(note, "TextEdit").getFileName() == "TextEdit.app", "the program that opens a file, by its name");
        check(mac::appFor(note, "NoSuchProgram") == File(), "none of that name: none");

        String error { "no answer" };
        bool answered = false;
        mac::openWith(folder.getChildFile("Missing.app"), note, [&](const String& e) { error = e; answered = true; });
        for (int i = 0; i < 100 && ! answered; ++i) MessageManager::getInstance()->runDispatchLoopUntil(50);
        check(answered && error.isNotEmpty(), "a program that does not start gives its reason");
        folder.deleteRecursively();
    }
    if (failures == 0) std::cout << "mac_host: ok\n";
    return failures == 0 ? 0 : 1;
}
