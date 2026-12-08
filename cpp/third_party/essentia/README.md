# Essentia, built for StruKture's ESSENTIA panel

[Essentia](https://essentia.upf.edu) is the audio analysis library of the Music Technology Group,
Universitat Pompeu Fabra (Barcelona). It is free software under the **GNU Affero General Public
License 3.0** (AGPL-3.0); a commercial licence is available from the MTG.

`CMakeLists.txt` here fetches Essentia at a pinned commit (`f0f6c358abd133e675710ce2d5f77cc935a75eb9`,
its archive checked by SHA-256) and libsamplerate 0.2.2 (BSD-2-Clause), and builds Essentia as a static
library with a KissFFT backend and without Eigen, FFTW or TensorFlow.

The way it is built comes from **EssentiaTD** by Darien Brito
(<https://github.com/DarienBrito/EssentiaTD>, AGPL-3.0): `overlay/src` is its `ci/` overlay —
`essentia_algorithms_reg.cpp` (the algorithm registrations Essentia's own waf build generates) and the
headers in `overlay/src/essentia/` patched to build without Eigen and under MSVC — copied over the
fetched tree at configure time. `overlay/src/version.h` is StruKture's. The analysis chains in
`cpp/juce_app/src/analysis/EssentiaFeatures.cpp` follow EssentiaTD's CHOPs and credit them where used.

## Licence

Essentia, EssentiaTD's files and StruKture's files that build on them are AGPL-3.0. Anyone given a
StruKture that links Essentia (`STRUKTURE_ENABLE_ESSENTIA`, ON by default) is owed its complete source
under the AGPL-3.0. While the repository is private its releases reach its collaborators only, and
`scripts/release.ps1` warns; it refuses to publish from a public repository whose `LICENSE` is not the
AGPL-3.0. Build with `-DSTRUKTURE_ENABLE_ESSENTIA=OFF` for a StruKture without it (the panel then says
Essentia is not in the build).
