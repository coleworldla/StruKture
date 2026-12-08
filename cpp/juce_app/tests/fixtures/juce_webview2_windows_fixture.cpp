/*
  A fixture for tests/test_backup_mute_patch.cmake (BACKUP STRUKTURE, 0.43.0): the shape of the two places in JUCE's
  modules/juce_gui_extra/native/juce_WebBrowserComponent_windows.cpp that cmake/PatchJuceWebView2Mute.cmake edits -
  the namespace's opening lines and the line where JUCE takes its ICoreWebView2 from the controller (the MIDI patch's
  anchor too). Not compiled. Kept with CRLF line endings, as a populated JUCE tree has them.
*/

namespace juce
{

struct FixtureWebView2
{
    void created()
    {
        auto callback = [weakThis = this] (ICoreWebView2Controller* controller)
        {
            if (weakThis != nullptr && controller != nullptr)
            {
                                controller->get_CoreWebView2 (weakThis->webView.resetAndGetPointerAddress());

                                if (weakThis->webView != nullptr)
                                {
                                    // the MIDI permission handler sits here in the patched tree
                                }
            }
        };
        (void) callback;
    }
};

} // namespace juce