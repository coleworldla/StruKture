// The window is closing [0.64.0]: when StruKture quits, when it waits for the page and when it asks the user.

#include "../src/QuitHandshake.h"

#include <iostream>

using juce::String;
using juce::var;
using strukture::QuitHandshake;
using Action = QuitHandshake::Action;

namespace {
int failures = 0;
void check(bool ok, const char* what) {
    if (! ok) { ++failures; std::cerr << "FAIL: " << what << "\n"; }
}
var info(const char* name, const char* error = nullptr) {
    auto* o = new juce::DynamicObject();
    o->setProperty("name", name);
    if (error != nullptr) o->setProperty("error", error);
    return var(o);
}
}

int main() {
    {
        QuitHandshake q;
        check(q.requested(false, 0.0) == Action::quit, "no page to ask (still starting, or hidden): it quits at once");
        check(q.requested(false, 10.0) == Action::none && ! q.waiting(), "once");
    }
    {
        QuitHandshake q;
        check(q.requested(true, 1000.0) == Action::ask && q.waiting(), "the page is asked");
        const int token = q.token();
        check(q.answered(token, "working", var(), 1050.0) == Action::none && q.waiting(), "it says it is saving");
        check(q.tick(9000.0) == Action::none, "a save may take its time");
        check(q.answered(token, "clean", var(), 9100.0) == Action::quit && ! q.waiting(), "saved: it quits");
        check(q.answered(token, "clean", var(), 9200.0) == Action::none && q.tick(99999.0) == Action::none, "once");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        check(q.tick(1999.0) == Action::none, "a page that says nothing gets two seconds");
        check(q.requested(true, 1999.5) == Action::none && q.token() == 1, "a second click does not ask again");
        check(q.tick(2000.0) == Action::quit, "nor start the wait again: no answer, it quits as it always did");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        q.answered(q.token(), "working", var(), 500.0);
        q.answered(q.token(), "working", var(), 14000.0);
        check(q.tick(15499.0) == Action::none, "a page that is saving gets fifteen seconds");
        check(q.tick(15500.0) == Action::confirm && q.openBox() && q.text().contains("still being saved"), "then the user decides");
        check(q.requested(true, 16000.0) == Action::none && q.tick(99999.0) == Action::none, "with one box, however often the window is closed");
        q.boxAnswered(false);
        check(q.answered(1, "clean", var(), 17000.0) == Action::none, "kept running: the late answer quits nothing");
        check(q.requested(true, 20000.0) == Action::ask && q.token() == 2, "the next close asks again");
        check(q.answered(1, "clean", var(), 20010.0) == Action::none && q.waiting(), "and an answer to the first one is not taken for it");
        check(q.answered(2, "clean", var(), 20020.0) == Action::quit, "its own is");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        check(q.answered(q.token(), "dirty", info("Northline Tour", "the disk is full"), 300.0) == Action::confirm && ! q.waiting(), "work that could not be saved is asked about");
        check(q.text().contains("\"Northline Tour\"") && q.text().contains("the disk is full"), "with the show's name and why");
        q.boxAnswered(false);
        q.requested(true, 1000.0);
        check(q.answered(q.token(), "dirty", info("Northline Tour"), 1100.0) == Action::confirm && q.text().contains("\"Northline Tour\" has changes that are not saved."), "or without a reason");
        q.boxAnswered(false);
        q.requested(true, 2000.0);
        check(q.answered(q.token(), "dirty", var(), 2100.0) == Action::confirm && q.text().startsWith("This show has changes"), "or a name");
        q.boxAnswered(false);
        q.requested(true, 3000.0);
        check(q.answered(q.token(), "something else", var(), 3100.0) == Action::none && q.tick(5000.0) == Action::quit, "an answer nobody knows is no answer");
    }
    // the boxes: this one, and the questions about a running show. One at a time - and whatever order they and the answers
    // come in, a later close can always quit
    {
        QuitHandshake q;
        check(! q.busy() && q.openBox(), "a question about the running show opens");
        check(q.busy() && ! q.openBox(), "one box, however often the window is closed");
        q.boxAnswered(true);
        check(q.requested(true, 0.0) == Action::ask && q.busy(), "Quit there: the page is asked, and a close click now opens no box over the save");
        q.answered(q.token(), "working", var(), 10.0);
        check(q.openBox(), "the system asks to quit while the page saves: its question opens");
        check(q.tick(15010.0) == Action::none && ! q.waiting(), "the save takes too long behind that box: no second box");
        q.boxAnswered(true);
        check(q.requested(true, 16000.0) == Action::ask && q.token() == 2, "Quit there asks the page again");
        check(q.answered(2, "dirty", info("Northline Tour"), 16100.0) == Action::confirm && q.openBox(), "and now its box opens");
        q.boxAnswered(false);
        check(! q.busy() && q.requested(true, 20000.0) == Action::ask, "kept running: the next close asks again");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        q.openBox();
        check(q.answered(q.token(), "dirty", info("Northline Tour"), 100.0) == Action::none, "unsaved work behind another box: no second box");
        q.boxAnswered(false);
        check(! q.busy() && q.requested(true, 5000.0) == Action::ask, "kept running: the next close asks again");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        q.answered(q.token(), "working", var(), 10.0);
        q.openBox();
        q.boxAnswered(false);
        check(! q.waiting() && q.answered(1, "clean", var(), 900.0) == Action::none, "Keep Running in any box ends the request: the save that ends later quits nothing");
        check(q.tick(99999.0) == Action::none && q.requested(true, 100000.0) == Action::ask, "and the next close asks again");
    }
    {
        QuitHandshake q;
        q.requested(true, 0.0);
        q.answered(q.token(), "working", var(), 10.0);
        q.openBox();
        q.boxAnswered(true);
        check(q.requested(true, 500.0) == Action::none && q.waiting(), "Quit in a box while the page still saves: it goes on waiting for the same answer");
        check(q.answered(1, "clean", var(), 900.0) == Action::quit, "and quits with it");
    }
    if (failures == 0) std::cout << "quit handshake: all checks passed\n";
    return failures == 0 ? 0 : 1;
}
