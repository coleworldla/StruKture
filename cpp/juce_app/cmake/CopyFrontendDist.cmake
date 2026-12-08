# Copies the Vite-built desktop UI (frontend/dist) into the bundled UI directory
# next to the executable (or inside the .app bundle). Runs as a POST_BUILD step
# so a fresh `npm run build` is picked up by the next `cmake --build` without
# reconfiguring. The UI directory is replaced whole, so no file of an earlier UI ships.
# When frontend/dist does not exist nothing is bundled (a warning says so).
#
#   cmake -DSTRUKTURE_FRONTEND_DIST=<repo>/frontend/dist
#         -DSTRUKTURE_UI_OUT=<exe dir>/UI
#         -P CopyFrontendDist.cmake

if(NOT DEFINED STRUKTURE_FRONTEND_DIST OR NOT DEFINED STRUKTURE_UI_OUT)
    message(FATAL_ERROR "CopyFrontendDist.cmake needs STRUKTURE_FRONTEND_DIST and STRUKTURE_UI_OUT")
endif()

if(NOT EXISTS "${STRUKTURE_FRONTEND_DIST}/index.html")
    message(WARNING "frontend/dist is missing: no UI is bundled - run npm run build in frontend/")
    return()
endif()

# The whole UI directory is the bundle: hashed asset names (the desktop page's and the WEB REMOTE phone page's,
# dist/remote) would accumulate otherwise, and a file of the single-file UI before 0.62.0 must not ship.
file(REMOVE_RECURSE "${STRUKTURE_UI_OUT}")
file(MAKE_DIRECTORY "${STRUKTURE_UI_OUT}")
file(COPY "${STRUKTURE_FRONTEND_DIST}/" DESTINATION "${STRUKTURE_UI_OUT}")
message(STATUS "Bundled frontend/dist into ${STRUKTURE_UI_OUT}")
