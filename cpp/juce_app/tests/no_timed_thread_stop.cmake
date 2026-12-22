# juce::Thread::stopThread(ms) ends the thread by force once its time is up - on a busy computer that happens - and the locks
# it held are never given back. The app's threads all look for their stop, and whoever stops one waits: stopThread(-1).
file(GLOB_RECURSE files "${SRC_DIR}/*.cpp" "${SRC_DIR}/*.h")
list(LENGTH files count)
if(count LESS 50)
    message(FATAL_ERROR "no sources under ${SRC_DIR}")
endif()
foreach(file IN LISTS files)
    file(STRINGS "${file}" found REGEX "stopThread *\\( *[^- )]")
    foreach(line IN LISTS found)
        message(SEND_ERROR "${file}: ${line}")
    endforeach()
endforeach()
