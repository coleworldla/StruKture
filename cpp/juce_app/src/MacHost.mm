// MacHost.mm - see the header. [0.66.0]

#include "MacHost.h"

#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>

#include <juce_events/juce_events.h>

using namespace juce;

namespace strukture::mac {

void keepRunning() {
    static id activity = nil;
    if (activity != nil) return;
    activity = [[[NSProcessInfo processInfo] beginActivityWithOptions: (NSActivityUserInitiated | NSActivityLatencyCritical)
                                                               reason: @"StruKture runs a show"] retain];
}

namespace {
NSURL* urlOf(const File& file) {
    return [NSURL fileURLWithFileSystemRepresentation: file.getFullPathName().toRawUTF8() isDirectory: file.isDirectory() relativeToURL: nil];
}
WKWebView* webViewIn(NSView* view) {
    if ([view isKindOfClass: [WKWebView class]]) return (WKWebView*) view;
    for (NSView* child in [view subviews])
        if (auto* found = webViewIn(child)) return found;
    return nil;
}
}

bool keepPageRunning(void* nsView) {
    auto* web = webViewIn((NSView*) nsView);
    if (web == nil) return false;
    // WKWebView's own switch, private in name (WKWebViewPrivate.h) and there since macOS 10.12: asked for before it is used
    const auto occlusion = NSSelectorFromString(@"_setWindowOcclusionDetectionEnabled:");
    if (! [web respondsToSelector: occlusion]) return false;
    using Setter = void (*)(id, SEL, BOOL);
    reinterpret_cast<Setter>([web methodForSelector: occlusion])(web, occlusion, NO);
    return true;
}

File appFor(const File& document, const String& name) {
    const auto matches = [&name](const File& app) { return app.isDirectory() && app.getFileName().startsWithIgnoreCase(name); };
    @autoreleasepool {
        for (NSURL* app in [[NSWorkspace sharedWorkspace] URLsForApplicationsToOpenURL: urlOf(document)]) {   // the user's own choice first
            const File file(String::fromUTF8([[app path] UTF8String]));
            if (matches(file)) return file;
        }
    }
    for (const auto& folder : { File("/Applications"), File::getSpecialLocation(File::userHomeDirectory).getChildFile("Applications") }) {
        const auto standard = folder.getChildFile(name + ".app");
        if (matches(standard)) return standard;
    }
    return {};
}

void openWith(const File& app, const File& document, std::function<void(const String&)> done) {
    @autoreleasepool {
        [[NSWorkspace sharedWorkspace] openURLs: @[ urlOf(document) ]
                        withApplicationAtURL: urlOf(app)
                               configuration: [NSWorkspaceOpenConfiguration configuration]
                           completionHandler: ^(NSRunningApplication*, NSError* error) {
            const auto reason = error == nil ? String() : String::fromUTF8([[error localizedDescription] UTF8String]);
            MessageManager::callAsync([done, reason] { done(reason); });
        }];
    }
}

} // namespace strukture::mac
