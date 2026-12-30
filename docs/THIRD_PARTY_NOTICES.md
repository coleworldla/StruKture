# Third-party notices

What StruKture ships that it did not write, and the work its own code follows: for each, the version the build pins,
where it is in the app, the licence it comes under and the notice that licence asks to be passed on. The user guide's
**Open-source notices**, which ships inside the app, quotes the same notices, and the installer puts this file beside
`StruKture.exe` as `THIRD_PARTY_NOTICES.txt` (`installer/windows/StruKture.iss`).

Checked 2026-11-09 against what the build really takes: the sources CMake fetches (JUCE 8.0.4 at `51d11a2b`,
Link-4.1 at `9c909127` with asio-1-38-2 at `8806a680`, Essentia at `f0f6c358`, libsamplerate 0.2.2), the WebView2
SDK package it links, `rust/Cargo.lock`, `frontend/package-lock.json` and the source maps of the built interface,
and the version strings inside a release build of `StruKture.exe`. When a pin moves, its entry moves with it.

## StruKture's own licences

StruKture is free software. The app — everything in this repository not named below — is licensed under the
**GNU Affero General Public License, version 3 or later** (AGPL-3.0-or-later); its text is `LICENSE` at the top of the
source, and the installer puts it beside `StruKture.exe` as `LICENSE.txt`. The plugins that run inside other people's
software, and the core they share, are under the **MIT License**, each folder with its own `LICENSE`: `unreal/`
(StruKture Link, the Unreal Engine plugin), `blender/` (StruKture Link, the Blender add-on), `touchdesigner/`, `notch/`, `disguise/`, `rust/` (the SMPTE, lane and
sync core) and `cpp/src/` (its C++ side and the TouchDesigner CHOP). Copyright (c) 2026 Cole Emery. TDFam, in
`touchdesigner/Struks_TD_kit/kit/tdfam/`, keeps its own Apache-2.0 licence (below).

## At a glance

| Component | Version | Licence | In the app |
|---|---|---|---|
| JUCE | 8.0.4 | AGPL-3.0 (JUCE is dual-licensed; StruKture takes the AGPLv3) | `StruKture.exe` |
| FLAC (in JUCE) | libFLAC 1.4.3 | BSD-3-Clause | `StruKture.exe` |
| Ogg Vorbis (in JUCE) | libvorbis 1.3.7, libogg | BSD-3-Clause | `StruKture.exe` |
| libjpeg (in JUCE) | 6b | Independent JPEG Group | `StruKture.exe` |
| libpng (in JUCE) | 1.6.37 | libpng 2 | `StruKture.exe` |
| zlib (in JUCE) | 1.2.3 | zlib | `StruKture.exe` |
| HarfBuzz (in JUCE) | 9.0.0 | Old MIT | `StruKture.exe` |
| SheenBidi (in JUCE) | as JUCE 8.0.4 carries it | Apache-2.0 | `StruKture.exe` |
| Microsoft WebView2 loader | SDK 1.0.1901.177 | BSD-3-Clause (Microsoft) | `StruKture.exe` |
| Ableton Link | 4.1 | GPL-2.0-or-later | `StruKture.exe` |
| asio (in Link) | 1.38.2 | BSL-1.0 | `StruKture.exe` |
| Essentia, with EssentiaTD's overlay | `f0f6c358` (2.1-beta6-dev) | AGPL-3.0-or-later | `StruKture.exe` |
| KissFFT, Mersenne Twister, Cephes, spline, TNT (in Essentia) | as Essentia carries them | BSD-3-Clause, BSD, LGPL-3.0, public domain | `StruKture.exe` |
| libsamplerate | 0.2.2 | BSD-2-Clause | `StruKture.exe` |
| serde, serde_json, itoa, memchr, zmij; the Rust standard library | see the entry | MIT (each offers MIT) | `StruKture.exe` |
| React, React DOM, scheduler | 19.2.8, 19.2.8, 0.27.0 | MIT | `UI\` |
| zustand | 5.0.15 | MIT | `UI\` |
| Vite's module-preload helpers | 7.3.6 | MIT | `UI\` |
| Manrope, Red Hat Mono (fonts) | @fontsource 5.3.0 | OFL-1.1 | `UI\` |
| AHEasing (easing presets, written again) | — | Unlicense (public domain) | `UI\` |
| manimgx (rate functions, written again) [0.58.0] | `1fb4dd73` | MIT | `UI\` |
| lightact_adapter | lightact-mcp 0.1.0 + WRITER_BUILDS 2026-10-05 | MIT | `Helpers\lightact\` |
| go-stagelinq (StageLinQ framing followed) | — | MIT | `StruKture.exe` |
| TDFam, in the Struks TouchDesigner kit | 1.0.1 | Apache-2.0 | not in the app — the repository's `touchdesigner/` |

## In StruKture.exe

### JUCE 8.0.4

- **Project:** [juce-framework/JUCE](https://github.com/juce-framework/JUCE), tag `8.0.4`
  (`51d11a2be6d5c97ccf12b4e5e827006e19f0555a`), fetched by `cpp/juce_app/CMakeLists.txt` (`STRUKTURE_JUCE_TAG`).
  Two StruKture patches go over the fetched tree: `cmake/PatchJuceWebView2Midi.cmake` (Web MIDI inside the WebView2
  host) and `cmake/PatchJuceWebView2Mute.cmake` (BACKUP STRUKTURE's mute hook).
- **What StruKture has of it:** the modules `juce_core`, `juce_events`, `juce_data_structures`, `juce_graphics`,
  `juce_gui_basics`, `juce_gui_extra`, `juce_audio_basics`, `juce_audio_devices`, `juce_audio_formats`,
  `juce_audio_processors`, `juce_audio_utils`, `juce_cryptography`, `juce_osc` and `juce_dsp`, built into
  `StruKture.exe` — and, through them, the libraries in the entries below.
- **Licence:** JUCE's modules are dual-licensed under the AGPLv3 and the commercial JUCE 8 licence (its `LICENSE.md`).
  StruKture takes JUCE under the AGPLv3, the licence StruKture itself is under (`LICENSE`). JUCE's own notices are
  never removed or altered — the source keeps them.
- **Notice** (from JUCE's `LICENSE.md`):

```
The JUCE Framework
Copyright (c) Raw Material Software Limited

The JUCE Framework modules are dual-licensed under the AGPLv3
(https://www.gnu.org/licenses/agpl-3.0.en.html) and the commercial JUCE licence
(https://juce.com/legal/juce-8-licence/).

THE JUCE FRAMEWORK IS PROVIDED "AS IS" WITHOUT ANY WARRANTY, AND ALL WARRANTIES,
WHETHER EXPRESSED OR IMPLIED, INCLUDING WARRANTY OF MERCHANTABILITY OR FITNESS
FOR A PARTICULAR PURPOSE, ARE DISCLAIMED.
```

### FLAC — libFLAC 1.4.3, in JUCE

- **Where:** `juce_audio_formats/codecs/flac` (JUCE's copy, "minimal changes" — its `Flac Licence.txt`); the version is
  the one `StruKture.exe` reports (`reference libFLAC 1.4.3 20230623`). Reads and writes FLAC audio.
- **Licence:** BSD-3-Clause (Xiph.Org). **Notice:**

```
libFLAC - Free Lossless Audio Codec library
Copyright (C) 2000-2009  Josh Coalson
Copyright (C) 2011-2023  Xiph.Org Foundation

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

- Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

- Neither the name of the Xiph.Org Foundation nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Ogg Vorbis — libvorbis 1.3.7 and libogg, in JUCE

- **Where:** `juce_audio_formats/codecs/oggvorbis` (JUCE's copy, its changes marked "JUCE CHANGE STARTS HERE");
  `StruKture.exe` reports `Xiph.Org libVorbis 1.3.7`. Reads Ogg Vorbis audio.
- **Licence:** BSD-3-Clause (Xiph.Org). **Notice:**

```
Copyright (c) 2002-2020 Xiph.org Foundation

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

- Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.

- Redistributions in binary form must reproduce the above copyright
notice, this list of conditions and the following disclaimer in the
documentation and/or other materials provided with the distribution.

- Neither the name of the Xiph.org Foundation nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
``AS IS'' AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE FOUNDATION
OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### libjpeg 6b — the Independent JPEG Group's software, in JUCE

- **Where:** `juce_graphics/image_formats/jpglib` (`JVERSION "6b  27-Mar-1998"`). Decodes JPEG images, such as album
  art.
- **Licence:** the IJG licence (its `README`, LEGAL ISSUES). An executable must say so in its documentation:
  **this software is based in part on the work of the Independent JPEG Group.** **Notice:**

```
This software is based in part on the work of the Independent JPEG Group.

The authors make NO WARRANTY or representation, either express or implied,
with respect to this software, its quality, accuracy, merchantability, or
fitness for a particular purpose.  This software is provided "AS IS", and you,
its user, assume the entire risk as to its quality and accuracy.

This software is copyright (C) 1991-1998, Thomas G. Lane.
All Rights Reserved except as specified below.

Permission is hereby granted to use, copy, modify, and distribute this
software (or portions thereof) for any purpose, without fee, subject to these
conditions:
(1) If any part of the source code for this software is distributed, then this
README file must be included, with this copyright and no-warranty notice
unaltered; and any additions, deletions, or changes to the original files
must be clearly indicated in accompanying documentation.
(2) If only executable code is distributed, then the accompanying
documentation must state that "this software is based in part on the work of
the Independent JPEG Group".
(3) Permission for use of this software is granted only if the user accepts
full responsibility for any undesirable consequences; the authors accept
NO LIABILITY for damages of any kind.

These conditions apply to any software derived from or based on the IJG code,
not just to the unmodified library.  If you use our work, you ought to
acknowledge us.

Permission is NOT granted for the use of any IJG author's name or company name
in advertising or publicity relating to this software or products derived from
it.  This software may be referred to only as "the Independent JPEG Group's
software".

We specifically permit and encourage the use of this software as the basis of
commercial products, provided that all warranty or liability claims are
assumed by the product vendor.
```

### libpng 1.6.37, in JUCE

- **Where:** `juce_graphics/image_formats/pnglib`; `StruKture.exe` reports `libpng version 1.6.37 - April 14, 2019`.
  Reads and writes PNG images.
- **Licence:** the PNG Reference Library License (version 2 for this release). It asks for nothing in an executable;
  StruKture passes it on anyway. **Notice** (its `LICENSE`):

```
COPYRIGHT NOTICE, DISCLAIMER, and LICENSE
=========================================

PNG Reference Library License version 2
---------------------------------------

 * Copyright (c) 1995-2019 The PNG Reference Library Authors.
 * Copyright (c) 2018-2019 Cosmin Truta.
 * Copyright (c) 2000-2002, 2004, 2006-2018 Glenn Randers-Pehrson.
 * Copyright (c) 1996-1997 Andreas Dilger.
 * Copyright (c) 1995-1996 Guy Eric Schalnat, Group 42, Inc.

The software is supplied "as is", without warranty of any kind,
express or implied, including, without limitation, the warranties
of merchantability, fitness for a particular purpose, title, and
non-infringement.  In no event shall the Copyright owners, or
anyone distributing the software, be liable for any damages or
other liability, whether in contract, tort or otherwise, arising
from, out of, or in connection with the software, or the use or
other dealings in the software, even if advised of the possibility
of such damage.

Permission is hereby granted to use, copy, modify, and distribute
this software, or portions hereof, for any purpose, without fee,
subject to the following restrictions:

 1. The origin of this software must not be misrepresented; you
    must not claim that you wrote the original software.  If you
    use this software in a product, an acknowledgment in the product
    documentation would be appreciated, but is not required.

 2. Altered source versions must be plainly marked as such, and must
    not be misrepresented as being the original software.

 3. This Copyright notice may not be removed or altered from any
    source or altered source distribution.


PNG Reference Library License version 1 (for libpng 0.5 through 1.6.35)
-----------------------------------------------------------------------

libpng versions 1.0.7, July 1, 2000, through 1.6.35, July 15, 2018 are
Copyright (c) 2000-2002, 2004, 2006-2018 Glenn Randers-Pehrson, are
derived from libpng-1.0.6, and are distributed according to the same
disclaimer and license as libpng-1.0.6 with the following individuals
added to the list of Contributing Authors:

    Simon-Pierre Cadieux
    Eric S. Raymond
    Mans Rullgard
    Cosmin Truta
    Gilles Vollant
    James Yu
    Mandar Sahastrabuddhe
    Google Inc.
    Vadim Barkov

and with the following additions to the disclaimer:

    There is no warranty against interference with your enjoyment of
    the library or against infringement.  There is no warranty that our
    efforts or the library will fulfill any of your particular purposes
    or needs.  This library is provided with all faults, and the entire
    risk of satisfactory quality, performance, accuracy, and effort is
    with the user.

Some files in the "contrib" directory and some configure-generated
files that are distributed with libpng have other copyright owners, and
are released under other open source licenses.

libpng versions 0.97, January 1998, through 1.0.6, March 20, 2000, are
Copyright (c) 1998-2000 Glenn Randers-Pehrson, are derived from
libpng-0.96, and are distributed according to the same disclaimer and
license as libpng-0.96, with the following individuals added to the
list of Contributing Authors:

    Tom Lane
    Glenn Randers-Pehrson
    Willem van Schaik

libpng versions 0.89, June 1996, through 0.96, May 1997, are
Copyright (c) 1996-1997 Andreas Dilger, are derived from libpng-0.88,
and are distributed according to the same disclaimer and license as
libpng-0.88, with the following individuals added to the list of
Contributing Authors:

    John Bowler
    Kevin Bracey
    Sam Bushell
    Magnus Holmgren
    Greg Roelofs
    Tom Tanner

Some files in the "scripts" directory have other copyright owners,
but are released under this license.

libpng versions 0.5, May 1995, through 0.88, January 1996, are
Copyright (c) 1995-1996 Guy Eric Schalnat, Group 42, Inc.

For the purposes of this copyright and license, "Contributing Authors"
is defined as the following set of individuals:

    Andreas Dilger
    Dave Martindale
    Guy Eric Schalnat
    Paul Schmidt
    Tim Wegner

The PNG Reference Library is supplied "AS IS".  The Contributing
Authors and Group 42, Inc. disclaim all warranties, expressed or
implied, including, without limitation, the warranties of
merchantability and of fitness for any purpose.  The Contributing
Authors and Group 42, Inc. assume no liability for direct, indirect,
incidental, special, exemplary, or consequential damages, which may
result from the use of the PNG Reference Library, even if advised of
the possibility of such damage.

Permission is hereby granted to use, copy, modify, and distribute this
source code, or portions hereof, for any purpose, without fee, subject
to the following restrictions:

 1. The origin of this source code must not be misrepresented.

 2. Altered versions must be plainly marked as such and must not
    be misrepresented as being the original source.

 3. This Copyright notice may not be removed or altered from any
    source or altered source distribution.

The Contributing Authors and Group 42, Inc. specifically permit,
without fee, and encourage the use of this source code as a component
to supporting the PNG file format in commercial products.  If you use
this source code in a product, acknowledgment is not required but would
be appreciated.
```

### zlib 1.2.3, in JUCE

- **Where:** `juce_core/zip/zlib` (`ZLIB_VERSION "1.2.3"`). Compression, used by JUCE's zip and PNG code.
- **Licence:** the zlib licence (acknowledgement appreciated, not required). **Notice:**

```
(C) 1995-2004 Jean-loup Gailly and Mark Adler

  This software is provided 'as-is', without any express or implied
  warranty.  In no event will the authors be held liable for any damages
  arising from the use of this software.

  Permission is granted to anyone to use this software for any purpose,
  including commercial applications, and to alter it and redistribute it
  freely, subject to the following restrictions:

  1. The origin of this software must not be misrepresented; you must not
     claim that you wrote the original software. If you use this software
     in a product, an acknowledgment in the product documentation would be
     appreciated but is not required.
  2. Altered source versions must be plainly marked as such, and must not be
     misrepresented as being the original software.
  3. This notice may not be removed or altered from any source distribution.
```

### HarfBuzz 9.0.0, in JUCE

- **Where:** `juce_graphics/fonts/harfbuzz` (`HB_VERSION_STRING "9.0.0"`). Text shaping.
- **Licence:** the "Old MIT" licence: the copyright notice and its two paragraphs go with all copies. **Notice** (its
  `COPYING`):

```
HarfBuzz is licensed under the so-called "Old MIT" license.  Details follow.
For parts of HarfBuzz that are licensed under different licenses see individual
files names COPYING in subdirectories where applicable.

Copyright © 2010-2022  Google, Inc.
Copyright © 2015-2020  Ebrahim Byagowi
Copyright © 2019,2020  Facebook, Inc.
Copyright © 2012,2015  Mozilla Foundation
Copyright © 2011  Codethink Limited
Copyright © 2008,2010  Nokia Corporation and/or its subsidiary(-ies)
Copyright © 2009  Keith Stribley
Copyright © 2011  Martin Hosken and SIL International
Copyright © 2007  Chris Wilson
Copyright © 2005,2006,2020,2021,2022,2023  Behdad Esfahbod
Copyright © 2004,2007,2008,2009,2010,2013,2021,2022,2023  Red Hat, Inc.
Copyright © 1998-2005  David Turner and Werner Lemberg
Copyright © 2016  Igalia S.L.
Copyright © 2022  Matthias Clasen
Copyright © 2018,2021  Khaled Hosny
Copyright © 2018,2019,2020  Adobe, Inc
Copyright © 2013-2015  Alexei Podtelezhnikov

For full copyright notices consult the individual files in the package.


Permission is hereby granted, without written agreement and without
license or royalty fees, to use, copy, modify, and distribute this
software and its documentation for any purpose, provided that the
above copyright notice and the following two paragraphs appear in
all copies of this software.

IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE TO ANY PARTY FOR
DIRECT, INDIRECT, SPECIAL, INCIDENTAL, OR CONSEQUENTIAL DAMAGES
ARISING OUT OF THE USE OF THIS SOFTWARE AND ITS DOCUMENTATION, EVEN
IF THE COPYRIGHT HOLDER HAS BEEN ADVISED OF THE POSSIBILITY OF SUCH
DAMAGE.

THE COPYRIGHT HOLDER SPECIFICALLY DISCLAIMS ANY WARRANTIES, INCLUDING,
BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE.  THE SOFTWARE PROVIDED HEREUNDER IS
ON AN "AS IS" BASIS, AND THE COPYRIGHT HOLDER HAS NO OBLIGATION TO
PROVIDE MAINTENANCE, SUPPORT, UPDATES, ENHANCEMENTS, OR MODIFICATIONS.
```

### SheenBidi, in JUCE

- **Where:** `juce_graphics/unicode/sheenbidi` (JUCE's `JUCE_CHANGES.txt` lists its include-path changes; JUCE 8.0.4
  records no SheenBidi version). Bidirectional text.
- **Licence:** Apache-2.0 — the full text is under [The Apache License 2.0](#the-apache-license-20); SheenBidi has no
  `NOTICE` file. **Notice:** `Copyright (C) 2014-2022 Muhammad Tayyab Akram` (its source files), licensed under the
  Apache License, Version 2.0.

### Microsoft WebView2 loader — WebView2 SDK 1.0.1901.177

- **Where:** `WebView2LoaderStatic.lib` from the `Microsoft.Web.WebView2` 1.0.1901.177 NuGet package, which JUCE's
  `FindWebView2.cmake` finds; linked into `StruKture.exe` (`JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING`). It starts the
  Microsoft Edge WebView2 Runtime the interface runs in. The Runtime itself is Microsoft's: the installer fetches it
  from Microsoft when it is missing, and StruKture does not ship it.
- **Licence:** Microsoft's BSD-3-Clause-style licence (the package's `LICENSE.txt`; the package's `NOTICE.txt` covers
  build tools in it that StruKture does not use). **Notice:**

```
Copyright (C) Microsoft Corporation. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * The name of Microsoft Corporation, or the names of its contributors
may not be used to endorse or promote products derived from this
software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### Ableton Link 4.1

- **Project:** [Ableton/link](https://github.com/Ableton/link), tag `Link-4.1`
  (`9c9091275e707ab09d09a5a608fcdb84bf0dec85`), header-only, fetched by `cpp/juce_app/CMakeLists.txt`
  (`STRUKTURE_ABLETON_LINK_TAG`). One file includes it, `cpp/juce_app/src/timecode/AbletonLinkService.cpp`: DECK SYNC ›
  ABLETON LINK, FOLLOW and LEAD.
- **Licence:** **StruKture uses Link under its public licence, the GNU GPL 2.0 or later**, which allows its use in
  StruKture under the AGPL-3.0 (the note beside `STRUKTURE_ENABLE_ABLETON_LINK` in `cpp/juce_app/CMakeLists.txt`).
  **Notice** (Link's `LICENSE.md`, which also states its GPL terms):

```
Copyright 2016, Ableton AG, Berlin. All rights reserved.

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU General Public License as published by
the Free Software Foundation, either version 2 of the License, or
(at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
GNU General Public License for more details.

You should have received a copy of the GNU General Public License
along with this program.  If not, see <http://www.gnu.org/licenses/>.

If you would like to incorporate Link into a proprietary software application,
please contact <link-devs@ableton.com>.
```

### asio 1.38.2 — in Link

- **Where:** Link's `modules/asio-standalone` submodule (tag `asio-1-38-2`, `8806a6803cde7054c3049d3666d3ec36786568c5`;
  `ASIO_VERSION 103802`), header-only, Link's networking (`link_asio_1_38_2` in `StruKture.exe`).
- **Licence:** the Boost Software License 1.0. It asks nothing of machine code; StruKture passes it on anyway.
  **Notice:**

```
Copyright (c) 2003-2026 Christopher M. Kohlhoff (chris at kohlhoff dot com)

Distributed under the Boost Software License, Version 1.0. (See accompanying
file LICENSE_1_0.txt or copy at http://www.boost.org/LICENSE_1_0.txt)


Boost Software License - Version 1.0 - August 17th, 2003

Permission is hereby granted, free of charge, to any person or organization
obtaining a copy of the software and accompanying documentation covered by
this license (the "Software") to use, reproduce, display, distribute,
execute, and transmit the Software, and to prepare derivative works of the
Software, and to permit third-parties to whom the Software is furnished to
do so, all subject to the following:

The copyright notices in the Software and this entire statement, including
the above license grant, this restriction and the following disclaimer,
must be included in all copies of the Software, in whole or in part, and
all derivative works of the Software, unless such copies or derivative
works are solely in the form of machine-executable object code generated by
a source language processor.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE, TITLE AND NON-INFRINGEMENT. IN NO EVENT
SHALL THE COPYRIGHT HOLDERS OR ANYONE DISTRIBUTING THE SOFTWARE BE LIABLE
FOR ANY DAMAGES OR OTHER LIABILITY, WHETHER IN CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
DEALINGS IN THE SOFTWARE.
```

### Essentia [0.35.0]

- **Project:** [MTG/essentia](https://github.com/MTG/essentia) at `f0f6c358abd133e675710ce2d5f77cc935a75eb9`
  (`2.1-beta6-dev`), its archive pinned by SHA-256 in `cpp/third_party/essentia/CMakeLists.txt`, built as a static
  library: the core, streaming and the standard, spectral, tonal, rhythm, temporal, stats, complex and filters
  algorithms, with a KissFFT backend and without Eigen, FFTW or TensorFlow. The ESSENTIA panel and the ESS· routes.
- **Licence:** AGPL-3.0-or-later. Anyone given a StruKture with Essentia in is owed StruKture's complete source under
  the AGPL-3.0 (`AGENTS.md`; `scripts/release.ps1` warns while the repository is private and refuses a public one
  without the AGPL as its `LICENSE`). **Notice** (its `Essentia Licensing.txt`, part A):

```
Essentia is © Universitat Pompeu Fabra 2009-2020
Original Developers: See AUTHORS file

Essentia is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public
License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later
version.

Essentia is distributed in the hope that it will be useful, but WITHOUT  ANY WARRANTY; without even the implied warranty
of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License along with Essentia.  If not, see
<http://www.gnu.org/licenses/>.
```

#### What Essentia carries, in the part StruKture builds

Essentia's `Essentia Licensing.txt`, part B, lists the third-party code inside it:

```
B) This product uses certain third party software code

Mersenne Twister © Takuji Nishimura and Makoto Matsumoto, Hiroshima University and The University of Tokyo. Under the
BSD license terms. Project page at http://www.math.sci.hiroshima-u.ac.jp/~m-mat/MT/emt.html

splineutil.hpp and splineutil.cpp (from http://people.sc.fsu.edu/~jburkardt/cpp_src/spline/spline.html) under the GNU Lesser General Public
License v3. at http://people.sc.fsu.edu/~jburkardt/txt/gnu_lgpl.txt

TNT, in the public domain (project page at http://math.nist.gov/tnt/download.html)

Cephes Library, used under the BSD license with the explicit consent of the author by email <steve@moshier.net>
```

Of these, StruKture's build takes:

- **KissFFT 1.3.0** (`src/3rdparty/kiss_fft130`: `kiss_fft.c`, `tools/kiss_fftr.c`) — Essentia's FFT here.
  BSD-3-Clause. **Notice** (its `COPYING`):

```
Copyright (c) 2003-2010 Mark Borgerding

All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

    * Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.
    * Neither the author nor the names of any contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

- **Mersenne Twister** (`src/essentia/utils/MersenneTwister.h`, Richard J. Wagner's MTRand; `NoiseAdder` uses it).
  BSD-3-Clause. **Notice** (from the file):

```
Copyright (C) 1997 - 2002, Makoto Matsumoto and Takuji Nishimura,
Copyright (C) 2000 - 2003, Richard J. Wagner
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

  1. Redistributions of source code must retain the above copyright
     notice, this list of conditions and the following disclaimer.

  2. Redistributions in binary form must reproduce the above copyright
     notice, this list of conditions and the following disclaimer in the
     documentation and/or other materials provided with the distribution.

  3. The names of its contributors may not be used to endorse or promote
     products derived from this software without specific prior written
     permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED.  IN NO EVENT SHALL THE COPYRIGHT OWNER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL,
EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

- **Cephes Math Library** (`src/3rdparty/cephes/bessel`: gamma, hyperg, iv, polevl). The files say only
  `Copyright 1984, 1987, 1988, 1992, 2000 by Stephen L. Moshier`; Essentia uses them "under the BSD license with the
  explicit consent of the author", as part B above says.
- **spline** (`src/3rdparty/spline/splineutil.cpp`, by John Burkardt; Essentia's `Spline` and `CubicSpline`) —
  **GNU LGPL 3.0** (part B; the file says "distributed under the GNU LGPL license"). So StruKture.exe contains a
  library covered by the LGPL-3.0, which goes with the source under the AGPL-3.0 like the rest of Essentia.
- **TNT / JAMA** (`src/essentia/utils/tnt`, the Template Numerical Toolkit) — public domain, NIST.

`src/3rdparty/nnls/nnls.c` is compiled into the Essentia library too, but its one caller (`NNLSChroma`) is left out,
so it never reaches `StruKture.exe`. Essentia's Vamp SDK and TensorFlow code are not built.

### EssentiaTD — the overlay StruKture's Essentia build uses

- **Project:** [DarienBrito/EssentiaTD](https://github.com/DarienBrito/EssentiaTD) by Darien Brito, AGPL-3.0 (its
  `LICENSE`). Which EssentiaTD commit the overlay came from is not recorded (it came in with 0.35.0, `ee9e8adb`).
- **What StruKture has of it:** `cpp/third_party/essentia/overlay/src` is EssentiaTD's `ci/` overlay, copied over the
  fetched Essentia tree at configure time: `essentia_algorithms_reg.cpp` (the registration list Essentia's own waf
  build generates) and Essentia headers patched to build without Eigen and under MSVC (`essentiamath.h`,
  `essentiautil.h`, `pool.cpp`, `pool.h`, `roguevector.h`, `types.h` — they keep the MTG's AGPL headers, and
  `cpp/third_party/essentia/README.md` says what changed). `overlay/src/version.h` is StruKture's. The analysis chains in
  `cpp/juce_app/src/analysis/EssentiaFeatures.cpp` follow EssentiaTD's CHOPs and credit them where used.
- **Licence:** AGPL-3.0, like Essentia: StruKture's files that build on it are AGPL-3.0 too (`SPDX-License-Identifier:
  AGPL-3.0-or-later`). **Notice:** EssentiaTD, by Darien Brito — https://github.com/DarienBrito/EssentiaTD — licensed
  under the GNU Affero General Public License 3.0.

### libsamplerate 0.2.2

- **Project:** [libsndfile/libsamplerate](https://github.com/libsndfile/libsamplerate), the 0.2.2 release tarball,
  pinned by SHA-256 in `cpp/third_party/essentia/CMakeLists.txt`. Essentia's `Resample` ("Secret Rabbit Code" in
  `StruKture.exe`). Essentia's licensing file still calls it GPL; it is BSD-2-Clause since 0.1.9.
- **Licence:** BSD-2-Clause. **Notice** (its `COPYING`):

```
Copyright (c) 2012-2016, Erik de Castro Lopo <erikd@mega-nerd.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

1. Redistributions of source code must retain the above copyright
   notice, this list of conditions and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright
   notice, this list of conditions and the following disclaimer in the
   documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS
IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED
TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED
TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR
PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF
LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS
SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

### The Rust core's crates and the Rust standard library

- **Where:** `rust/` builds `strukture-ffi` as a static library linked into `StruKture.exe`
  (`STRUKTURE_USE_RUST_CORE`); through `strukture-core` it carries, at the versions `rust/Cargo.lock` pins:
  - **serde** 1.0.228 and **serde_core** 1.0.228 — MIT OR Apache-2.0; authors Erick Tryzelaar and David Tolnay
  - **serde_json** 1.0.150 — MIT OR Apache-2.0; authors Erick Tryzelaar and David Tolnay
  - **itoa** 1.0.18 — MIT OR Apache-2.0; author David Tolnay
  - **memchr** 2.8.0 — Unlicense OR MIT; Copyright (c) 2015 Andrew Gallant
  - **zmij** 1.0.21 — MIT; author David Tolnay
  - **the Rust standard library** (std, core, alloc; rustc 1.98.0 on the release machine) — Apache-2.0 OR MIT;
    copyright The Rust Project Developers. The parts it carries under other licences (the Unicode data in `core` is
    Unicode-3.0) are listed in its own `COPYRIGHT-library.html`, which every Rust toolchain installs.

  `serde_derive`, `syn`, `quote`, `proc-macro2` and `unicode-ident` run only while building, as procedural macros;
  none of them is in `StruKture.exe`.
- **Licence:** StruKture takes each of them under the MIT licence. serde's, serde_json's, itoa's and zmij's
  `LICENSE-MIT` carry no copyright line of their own, so their authors (from each `Cargo.toml`) stand in for it.
  **Notice:**

```
serde, serde_core, serde_json: Copyright (c) Erick Tryzelaar and David Tolnay
itoa, zmij: Copyright (c) David Tolnay
memchr: Copyright (c) 2015 Andrew Gallant
The Rust standard library: Copyright (c) The Rust Project Developers

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### go-stagelinq — StageLinQ

- **What StruKture has of it:** `cpp/juce_app/src/timecode/StageLinqService.cpp` — DECK SYNC's StageLinQ discovery and
  BeatInfo framing follow [icedream/go-stagelinq](https://github.com/icedream/go-stagelinq), the MIT-licensed protocol
  reference (the file says so). StruKture's C++ is its own; the notice is given because the framing follows that code.
- **Licence:** MIT. **Notice:**

```
MIT License

Copyright (c) 2021 Carl Kittelberger <icedream@icedream.pw>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## In the interface (`UI\`)

The interface is built by Vite from `frontend/`; the bundle's source maps show these packages in it, at the versions
`frontend/package-lock.json` pins. The WEB REMOTE page (`UI\remote`) is built from the same packages.

### React 19.2.8, React DOM 19.2.8 and scheduler 0.27.0

- **Licence:** MIT. **Notice** (each package's `LICENSE`):

```
MIT License

Copyright (c) Meta Platforms, Inc. and affiliates.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### zustand 5.0.15

- **Licence:** MIT. **Notice** (its `LICENSE`):

```
MIT License

Copyright (c) 2019 Paul Henschel

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Vite 7.3.6 — its module-preload helpers

- **Where:** the module-preload polyfill and the preload helper that Vite writes into the interface's main script.
  The rest of Vite is a build tool and is not in the app.
- **Licence:** MIT. **Notice** (Vite's `LICENSE.md`, "Vite core license"):

```
MIT License

Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### Manrope and Red Hat Mono — the fonts

- **Where:** `@fontsource/manrope` 5.3.0 and `@fontsource/red-hat-mono` 5.3.0: the font files in `UI\assets` and
  `UI\remote\assets`, and embedded in the USER GUIDE's page (`UI\guide`), where `scripts/build-user-guide.mjs` also
  writes each font's `LICENSE` into an HTML comment. From 0.62.0 they are also embedded in `StruKture.exe` for the
  start-up splash: TTF files made from the same packages' WOFF files, in `cpp/juce_app/assets/fonts` with each
  font's licence beside them (`OFL-Manrope.txt`, `OFL-RedHatMono.txt`).
- **Licence:** SIL Open Font License 1.1 — the full text is under
  [The SIL Open Font License 1.1](#the-sil-open-font-license-11). **Notice** (each package's `LICENSE`):

```
Manrope: Copyright 2019 The Manrope Project Authors (https://github.com/sharanda/manrope)
Red Hat Mono: Copyright 2024 The Red Hat Project Authors (https://github.com/RedHatOfficial/RedHatFont)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL
```

### AHEasing — the easing presets

- **What StruKture has of it:** `frontend/src/engine/curveMath.ts`, `EASINGS` — the 31 easing presets of CURVE LAB,
  SIGNAL NOTES and KEYFRAMES, written again in TypeScript from AHEasing's `easing.c`
  ([warrenm/AHEasing](https://github.com/warrenm/AHEasing)). No file was copied.
- **Licence:** the Unlicense — a public-domain dedication — from AHEasing 1.3.2 (2022); the WTFPL before that. Neither
  asks for a notice; this is credit.

### manimgx — rate functions and animation presets [0.58.0]

- **Project:** [academa-labs/manimgx](https://github.com/academa-labs/manimgx), read at commit
  `1fb4dd7327bf5ed7d0c40d022c05cb816455ae1d` (2026-10-24). Licence: MIT (its `LICENSE` and `REUSE.toml`).
- **What StruKture has of it:**
  - `frontend/src/engine/rateCurves.ts` — manimgx's 44 rate functions (`src/manimgx/animation/easing.py`, itself a
    port of Manim Community's `utils/rate_functions.py`, MIT) written again in TypeScript from their formulas, with
    manimgx's default parameters; and the scalar curves of 14 of its animation presets (`src/manimgx/animation/motion.py`:
    FadeIn, FadeOut, Indicate, Wiggle, Flash, Circumscribe, ShowPassingFlash, DrawBorderThenFill, Write, SpiralIn,
    FocusOn, Broadcast, ApplyWave, Rotating) at their default run times. Blink's square wave is in
    `frontend/src/engine/movePresets.ts`. No manimgx source file was copied.
  - `frontend/src/engine/__fixtures__/manimgx-rate-functions.golden.json` — manimgx's
    `docs/content/javascripts/rate-functions.json`, copied unchanged: every rate function at 121 times, which
    `rateCurves.test.ts` holds StruKture's formulas to. Test data only; it is not in the app.
- **Notice** (the holders are those of `easing.py`'s SPDX lines):

```
MIT License

Copyright (c) 2026 Academa, Inc.
Copyright (c) 2024 the Manim Community Developers
Copyright (c) 2018 3Blue1Brown LLC

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## In the helpers (`Helpers\`)

### lightact_adapter — the LightAct curve adapter

- **Where:** `scripts/lightact/lightact_adapter` (`__init__.py`, `curve_import.py`, `strukture_native.py`,
  `lightact.curve-import.v1.schema.json`), installed as `Helpers\lightact\lightact_adapter` with its `LICENSE` beside
  it. Vendored byte for byte from the LightAct MCP repository — `VENDORED_FROM = "lightact-mcp 0.1.0 + WRITER_BUILDS
  2026-10-05"`, hashes pinned in `VENDORED_SHA256` and checked by `tests/test_vendored.py`. The LIGHTACT BRIDGE's one
  native writer.
- **Licence:** MIT. **Notice** (its `LICENSE`):

```
MIT License

Copyright (c) 2026 LightAct MCP contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Credit: the work DECK SYNC's own code follows

DECK SYNC's Pro DJ Link and rekordbox code is StruKture's own, written from Deep Symmetry's public documentation of
the formats, which it credits where it follows them: the
[DJ Link Ecosystem Analysis](https://djl-analysis.deepsymmetry.org/) (`ProDjLinkPackets.h`, `ProDjLinkService.cpp`),
Beat Link's `CueList.java` ([Deep-Symmetry/beat-link](https://github.com/Deep-Symmetry/beat-link)) and Crate Digger's
`rekordbox_anlz.ksy` ([Deep-Symmetry/crate-digger](https://github.com/Deep-Symmetry/crate-digger)) for the cue lists
(`ProDjLinkDbClient.cpp`, `frontend/src/engine/deckCues.ts`).

## In StruKture's repository, not in the app

### TDFam 1.0.1 — the Struks TouchDesigner kit

- **Where:** `touchdesigner/Struks_TD_kit/kit/tdfam` — TDFam's `TDFam_create.tox` with its `LICENSE` and `NOTICE`, and
  `struks_fam.tox`, the Struks family built with it, which carries a one-line fix in `TDFamRegistry/OpManager` (the
  kit's `README.md`, "Local TDFam patch"). The kit is not in the installer and no release has carried it; whoever is
  given the kit gets the `LICENSE` and `NOTICE` in `kit/tdfam/` with it.
- **Licence:** Apache-2.0 — the full text is under [The Apache License 2.0](#the-apache-license-20). **Notice** (its
  `NOTICE`):

```
TDFam

Copyright 2025-2026 Lyell Hintz, Dan Molnar, and TDFam contributors.

TDFam was created by Lyell Hintz / dotsimulate and Dan Molnar / Function Store.

Project links:
- dotsimulate: https://dotsimulate.com
- Function Store: https://www.functionstore.xyz/link-in-bio

TDFam is an open-source TouchDesigner framework for creating, registering,
distributing, and updating custom operator families. It includes the TDFam
core, TD Registry, menu integration, manifest system, stubbing and update
tools, callbacks, configuration import/export, examples, documentation, and
related support files distributed with this project.

This product is licensed under the Apache License, Version 2.0.
See the LICENSE file for the full license text.

If you distribute TDFam, a modified version of TDFam, or a TouchDesigner
component or operator family that includes TDFam, preserve the Apache-2.0
license notices and this NOTICE file as required by the license.

TouchDesigner is a product of Derivative Inc. TDFam is not affiliated with,
endorsed by, sponsored by, or officially supported by Derivative Inc.
```

### The TouchDesigner side's easing functions and DJ adapters

- `scripts/easing_p.py` (with `scripts/curve_eval.py`, for TouchDesigner) is a Python port of AHEasing, from a 2016
  gist by zeffii that carries AHEasing's original WTFPL header — so it is AHEasing's, under the WTFPL, now the
  Unlicense. That settles the question `docs/OPEN_SOURCE_RELEASE_READINESS_2026-07-12.md` (item 5) asked about it.
- `cpp/src/ProDJLinkAdapter.*` and `cpp/src/StageLinQAdapter.*` (the TouchDesigner CHOP, `BUILD_TD_PLUGIN`, not part of
  the app) name prolink-go (MIT) and go-stagelinq as references; they are still stubs, and nothing of either is in them.

## Not in this list

- **Downloaded on the user's computer, from their own sources, and never shipped by StruKture:** the Microsoft Edge
  WebView2 Runtime (the installer fetches Microsoft's bootstrapper when it is missing), Python 3.12 (python.org, when
  the installer's option is ticked), the stem engine (Settings › MODELS & PROJECT › INSTALL STEM ENGINE: PyTorch,
  Demucs, faster-whisper and the aligner, from their package indexes), EARSHOT (`install_earshot`) and DeFormer
  (`install_deformer`: Meta's code from github.com/facebookresearch/DeFormer and its two models from
  huggingface.co/facebook/DeFormer, both CC BY-NC 4.0, non-commercial use). None of DeFormer is in this repository or
  the installer.
- **StruKture's own:** its C++, TypeScript and Python, StruKture Link for Unreal Engine (`Helpers\unreal\StruKtureLink`)
  and for Blender (`Helpers\blender\StruKture_Link_Blender.zip`),
  the Notch and disguise StruKture Link pages, the helpers' scripts and the lyric visualizer files.
- **The bundled models:** the official builds, from 0.62.0, carry no model weights — no `Models` folder beside the app.
  SectionNet and PulseNet are StruKture's own networks, bundled only in private builds; the rights in the data they
  learned from are their own review — `docs/OPEN_SOURCE_RELEASE_READINESS_2026-07-12.md`, item 4.
- **Build tools**, which leave nothing in the app but Vite's helpers above: CMake, MSVC, cargo, Node, TypeScript, Vite,
  Vitest, marked (turns the guide into HTML at build time) and Inno Setup.
- **What the build leaves out of JUCE and Essentia:** JUCE's `juce_opengl` (GLEW, Mesa, Khronos), `juce_javascript`
  (CHOC, QuickJS) and `juce_box2d`, its plugin SDKs (AudioUnitSDK, AAX, VST3, LV2, pslextensions — plugin hosting is
  off) and Oboe (Android); Essentia's FFTW, Eigen, TensorFlow and Vamp SDK, and `nnls.c` (above).

## Licence texts

### The Apache License 2.0

For SheenBidi (in `StruKture.exe`) and TDFam (in the repository's TouchDesigner kit). As SheenBidi's `LICENSE` has it:

```
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

### The SIL Open Font License 1.1

For Manrope and Red Hat Mono, whose copyright lines are under
[Manrope and Red Hat Mono — the fonts](#manrope-and-red-hat-mono--the-fonts). As their `LICENSE` has it:

```
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

### The GNU licences

Named above, not copied here: the [GNU AGPL 3.0](https://www.gnu.org/licenses/agpl-3.0.html) (Essentia, EssentiaTD,
and JUCE's open-source option), the [GNU LGPL 3.0](https://www.gnu.org/licenses/lgpl-3.0.html) with the
[GNU GPL 3.0](https://www.gnu.org/licenses/gpl-3.0.html) it builds on (Essentia's spline code) and the
[GNU GPL 2.0](https://www.gnu.org/licenses/old-licenses/gpl-2.0.html) (Link's licence, which StruKture uses it under).
StruKture's own `LICENSE` is the full AGPL-3.0 text; the others go out with StruKture's source.
