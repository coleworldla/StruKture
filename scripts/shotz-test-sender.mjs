// shotz-test-sender.mjs: SHOTZ status protocol 1 → StruKture's SHOTZ plugin. Node 18+, no dependencies.
// The StruKture session can copy this file anywhere (wave 10, design §11.8; docs/build/wave10-strukture-plugin.md).
//
//   node shotz-test-sender.mjs [--host 127.0.0.1] [--port 9120] [--cams 8] [--bpm 120] [--song-id song_0123456789ab]
//                              [--title "Test song"] [--print]
//
// A cut every 2 bars cycling the cameras, a standby one beat before each, `next` counting down; every 30 s
// rehearsal → chase SAFE → chase ARMED → ARMED with auto-cut held, so every status line of the plugin shows.
// Whole numbers go out as `i`, other numbers as `f`, exactly as SHOTZ's node-osc encoder types them (checked against
// node-osc's decoder in SHOTZ: tools/sim/shotz-status-sender.test.ts). Ctrl+C stops it: every level lane in StruKture
// falls to 0 within 2 s.
import dgram from 'node:dgram'
import { pathToFileURL } from 'node:url'

// OSC 1.0: a string is UTF-8, NUL-terminated, padded to 4 bytes; i = int32 big-endian; f = float32 big-endian.
const pad = (b) => Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)])
const ostr = (s) => pad(Buffer.from(`${s}\0`, 'utf8'))

/** One OSC message with explicit type tags (`types` without the leading ','). */
export function message(address, types, args) {
  const parts = [ostr(address), ostr(`,${types}`)]
  for (let k = 0; k < types.length; k++) {
    const t = types[k]
    const v = args[k]
    if (t === 's') parts.push(ostr(String(v)))
    else {
      const b = Buffer.alloc(4)
      if (t === 'i') b.writeInt32BE(Math.trunc(v))
      else b.writeFloatBE(v)
      parts.push(b)
    }
  }
  return Buffer.concat(parts)
}

/** SHOTZ's typing: a string `s`, a whole number `i`, any other number `f`. */
export const typesOf = (args) => args.map((a) => (typeof a === 'string' ? 's' : Number.isInteger(a) ? 'i' : 'f')).join('')

/** The `/shotz/status/*` messages of protocol 1, as [address, types, args]. */
export const P = '/shotz/status'
export const status = {
  hello: (app, version, session) => [`${P}/hello`, 'ssii', [app, version, 1, session]],
  state: (mode, armed, held, halted, songGuard) => [`${P}/state`, typesOf([1, mode, armed, held, halted, songGuard]), [1, mode, armed, held, halted, songGuard]],
  armed: (v) => [`${P}/armed`, 'i', [v]],
  held: (v) => [`${P}/held`, 'i', [v]],
  song: (title, id, position) => [`${P}/song`, 'ssi', [title, id, position]],
  program: (cam, count) => [`${P}/program`, 'ii', [cam, count]],
  preview: (cam, count) => [`${P}/preview`, 'ii', [cam, count]],
  cam: (n, on) => [`${P}/cam/${n}`, 'i', [on]],
  cut: (cam, seq, cue, sec, session) => [`${P}/cut`, typesOf([cam, seq, cue, sec, session]), [cam, seq, cue, sec, session]],
  standby: (cam, cue, sec) => [`${P}/standby`, typesOf([cam, cue, sec]), [cam, cue, sec]],
  next: (cam, cue, sec) => [`${P}/next`, typesOf([cam, cue, sec]), [cam, cue, sec]],
}

function opt(argv, name, dflt) {
  const i = argv.indexOf(`--${name}`)
  return i > 0 && i + 1 < argv.length ? argv[i + 1] : dflt
}

export function run(argv = process.argv) {
  const HOST = opt(argv, 'host', '127.0.0.1')
  const PORT = Number(opt(argv, 'port', '9120'))
  const CAMS = Number(opt(argv, 'cams', '8'))
  const BEAT = 60 / Number(opt(argv, 'bpm', '120'))
  const SONG_ID = opt(argv, 'song-id', 'song_0123456789ab')
  const TITLE = opt(argv, 'title', 'Test song')
  const PRINT = argv.includes('--print')
  const SESSION = Math.floor(Date.now() / 1000) % 2147483647 // a new session per run: the plugin restarts its cut count

  const sock = dgram.createSocket('udp4')
  const send = ([address, types, args]) => {
    sock.send(message(address, types, args), PORT, HOST)
    if (PRINT) console.log(`${address} ,${types} ${args.map((a) => JSON.stringify(a)).join(' ')}`)
  }

  const t0 = Date.now()
  const secs = () => (Date.now() - t0) / 1000
  const round = (v) => Math.round(v * 1000) / 1000
  let program = 1
  let cutSeq = 0
  // Every 30 s: rehearsal → chase SAFE → chase ARMED → ARMED with auto-cut held, so every status line shows.
  function phase() {
    const p = Math.floor(secs() / 30) % 4
    return { mode: p === 0 ? 'rehearsal' : 'chase', armed: p >= 2 ? 1 : 0, held: p === 3 ? 1 : 0 }
  }
  function refresh() {
    const ph = phase()
    const preview = (program % CAMS) + 1
    const toNext = round(8 * BEAT - (secs() % (8 * BEAT)))
    send(status.state(ph.mode, ph.armed, ph.held, 0, 0))
    send(status.armed(ph.armed))
    send(status.held(ph.held))
    send(status.song(TITLE, SONG_ID, 1))
    send(status.program(program, CAMS))
    send(status.preview(preview, CAMS))
    for (let n = 1; n <= CAMS; n++) send(status.cam(n, n === program ? 1 : 0))
    send(status.next(preview, String(cutSeq + 2), toNext))
  }
  function cut() {
    program = (program % CAMS) + 1
    cutSeq += 1
    send(status.cut(program, cutSeq, String(cutSeq + 1), round(secs()), SESSION))
    refresh()
    setTimeout(() => send(status.standby((program % CAMS) + 1, String(cutSeq + 2), round(BEAT))), 7 * BEAT * 1000)
  }
  send(status.hello('SHOTZ test sender', '1.0.0', SESSION))
  refresh()
  const timers = [
    setInterval(refresh, 500), // 2 Hz, SHOTZ's default
    setInterval(() => send(status.hello('SHOTZ test sender', '1.0.0', SESSION)), 5000),
    setInterval(cut, 8 * BEAT * 1000), // a cut every 2 bars
  ]
  console.log(`SHOTZ status protocol 1 → ${HOST}:${PORT}, ${CAMS} cameras, a cut every 2 bars at ${Math.round(60 / BEAT)} BPM.`)
  console.log('Ctrl+C stops it: every level lane in StruKture falls to 0 within 2 s.')
  return {
    stop() {
      for (const t of timers) clearInterval(t)
      sock.close()
    },
  }
}

// Run only when executed directly (`node shotz-test-sender.mjs`), never on import.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
