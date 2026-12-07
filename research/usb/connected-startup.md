# Connected warm-start capture, 2026-12-02

The three reviewed ROMs reach the early direct-mode clear through their normal
foreground attach dispatcher. The requested DebugTool, MicroPython and
AlphaWordPlus images receive native `MSG_INIT` in that order on every ROM.
The useful late RAM hook is the **foreground applet handler**, which receives
`MSG_SETFOCUS` (`0x19`) before the first USB dispatch. Two much larger returning
startup calls can run with tracing suspended before installing that hook.

## Scope and reproduction

The capture uses fresh disposable flash/RAM/config, native cold-start confirmation
keys, then a **synthetic continuation at the original SmallROM warm-restart PC**.
It clears the applet-init cookie to exercise all three initializers. It does not
replay the updater upload/erase/bus-error protocol. From the restart PC onward,
firmware control flow is unmodified: no jump into the USB selector, branch patch,
mode-byte write, or guest T tracing is used.

AS3000 uses `mame-usb/asma3k` with an explicit local PDIUSBD11 host attach/reset
before warm restart. Neo uses `mame/neodiag` with board-pin fixtures: PF6 high,
PF7 low, PG1 low during warm startup. The original cable classifier returns 3
(USB). These fixtures replace otherwise unimplemented GPIO inputs; **Neo USB
controller operation/enumeration is not established by these captures**. The
actual USB mode clear is reached through ordinary ROM branches.

The main/SmallROM identities are pinned by `rom-inventory.json` and the existing
trace-bridge profiles. Applet hashes for this run:

| Image         | SHA256                                                             |
| ------------- | ------------------------------------------------------------------ |
| DebugTool     | `9eeef362d5001cb0b81829c657dab027c4a1cf490694120cf7bb922cc03ce74b` |
| MicroPython   | `55dcdb003e1ed1d98a0460ea35d4f29d2c03aef9fd660ebf4a1c46f48cd946d8` |
| AlphaWordPlus | `22fc6a9b7ab96b332965074d81e88a61574c82bd118cd0a5122ff17eda348515` |

AS3000 and Neo 3.01 applets start at `408000`; Neo 3.15 applets start at
`470000`. The verifier requires each first applet entry to come from the native
`PEA #$18; MOVEA (A2),A0; JSR (A0)` dispatch, so an empty applet scan cannot pass.

From the workspace root, use an empty disposable output directory per ROM:

```sh
python3 betasync/research/usb/capture-connected-startup.py /tmp/startup-as3000 --variant as3000 --applets /tmp/applets
python3 betasync/research/usb/capture-connected-startup.py /tmp/startup-neo301 --variant neo_3_01 --applets /tmp/applets
python3 betasync/research/usb/capture-connected-startup.py /tmp/startup-neo315 --variant neo_3_15 --applets /tmp/applets
```

The runner invokes `summarize-connected-startup.py`, which checks ordered
landmarks, native MSG_INIT order, actual returning foreground calls and the
post-clear endpoint. It leaves raw evidence only in the explicitly chosen output
directory; delete that directory after inspecting its summary. Host debugger
logging temporarily omits a verified post-INIT clock-wait loop; that loop still
executes normally. MAME also collapses repeated instruction sequences, so line
counts below are **partial recorded instruction counts, not cycle counts or a
hardware speed measurement**. Neo LCD RAM stability is used to sequence native
confirmation keys, with no model/vision or screen-content acceptance assertion.

## Actual connected paths

| ROM         | SmallROM restart | Main entry | Attach dispatcher | Call into USB | USB entry | Clear    | Existing post-clear hook |
| ----------- | ---------------- | ---------- | ----------------- | ------------- | --------- | -------- | ------------------------ |
| AS3000 3.01 | `40051E`         | `4C007A`   | `4C7E62`          | `4C7F00`      | `4CC4BE`  | `4CC5A6` | `4CC5AC`                 |
| Neo 3.01    | `40059E`         | `5C007A`   | `5C76B4`          | `5C7728`      | `5CC0E2`  | `5CC168` | `5CC16E`                 |
| Neo 3.15    | `40059E`         | `410082`   | `417D0E`          | `417D8C`      | `41CA36`  | `41CAC2` | `41CAC8`                 |

All three use the foreground loop's private attach path. Hooking only the public
SystemHandleEvents syscall would not cover this route. There are **no A-line
calls between USB entry and the early clear** in these captures. An A-line hook
must therefore restore tracing before entering that part of the ROM.

Neo 3.01 happened to take a timer interrupt during USB setup: `5CF676` called
the function loaded from RAM `4364`. AS3000 and Neo 3.15 had no indirect calls in
that interval. This is evidence of a timing-dependent interrupt callback, not a
callback that all three paths require before the mode clear. Do not rely on a
periodic interrupt to wake tracing in time.

## Large returning regions to skip

These **specific calls actually returned before USB entry on every captured
connected path**. Suspend tracing, replace the RAM return address with a small
resume trampoline, then rearm T and continue at the original return PC. This
skips tracing instructions; it does not skip firmware initialization or delays.

| ROM      | Applet initialization call → entry → return | Startup selection call → entry → return |
| -------- | ------------------------------------------- | --------------------------------------- |
| AS3000   | `4C745A → 4C7470 → 4C745C`                  | `4C7460 → 4C8824 → 4C7464`              |
| Neo 3.01 | `5C6CAC → 5C6CC2 → 5C6CAE`                  | `5C6CB2 → 5C808A → 5C6CB6`              |
| Neo 3.15 | `4171B2 → 4171D2 → 4171B4`                  | `4171BC → 41880A → 4171C0`              |

Initialization and selection account for about 2.52 million recorded instructions
on AS3000 and 5.47 million on each Neo, before the first foreground applet call.
This is the large optimization opportunity, including post-INIT display/wait
work that a hook immediately after the last MSG_INIT would still trace.

A broader independently identifiable target is **native Sleep, public slot
`0x35` / opcode `A0D4`**: `4CF66C`, `5D376A`, `424780`. All three bodies have the same
structure: either program/poll a hardware timer or poll the clock until a
deadline, then RTS. They do not call the foreground USB dispatcher. A native
entry/return trampoline also catches direct ROM calls to Sleep, which an A-line
trap filter alone misses. The captured startup-selection paths spend roughly
1.10 million AS3000 / 2.26 million Neo recorded instructions inside one such
wait. Interrupts must continue normally while the foreground function runs with
T clear. Shutdown/reset-specific coverage has not been captured here.

Do not put the only return trampoline on the top-level main-ROM entry:
`4C007A`/`5C007A`/`410082` resets SP, and the foreground entry resets it again.
The child routines in the table have observed normal returns; the top-level
startup does not provide that guarantee.

## Latest useful RAM hook

The foreground setup computes the active applet's entry address from its header
and writes a RAM function pointer, then sends `MSG_SETFOCUS`. This is an actual
required callback in the captured paths, rather than a timer that might fire.

| ROM      | RAM handler slot | ROM store; install immediately after | First focus call → return | Last observed foreground return before USB |
| -------- | ---------------- | ------------------------------------ | ------------------------- | ------------------------------------------ |
| AS3000   | `3DFA`           | `4C7C70`; next PC `4C7C72`           | `4C7CE6 → 4C7CE8`         | `4C7E52` (idle)                            |
| Neo 3.01 | `3E52`           | `5C74C2`; next PC `5C74C4`           | `5C7538 → 5C753A`         | `5C753A` (focus)                           |
| Neo 3.15 | `3E8A`           | `417AB4`; next PC `417AB6`           | `417B24 → 417B26`         | `417B26` (focus)                           |

Install **after the stock pointer store**, since an earlier installation gets
overwritten. A wrapper can save the original handler, restore the stock slot,
replace the current callback's stack return address, and tail-call the original
handler with T clear. Its return trampoline restores tracing before the next
foreground USB poll. Preserve registers, arguments, CCR, SR and stack shape.
This wrapper/trampoline is a proposed implementation; these captures establish
its call/return boundaries, not execution of a new injected wrapper.

Both Neo runs enter USB setup after their first focus callback returns, with
988 / 1003 recorded instructions between that return and USB entry. AS3000
instead runs 304 idle callbacks before USB becomes ready; the final observed
idle return is 84,059 recorded instructions before USB entry. The first focus
return is the common predictable resume point. The identity of AS3000's _last_
idle callback depends on debounce/interrupt timing and cannot be selected in
advance from this capture. A persistent callback wrapper could suspend tracing
inside each applet invocation and resume it on each return.

Recommended implementation order: add returning-call suspension for the two
startup regions (and native Sleep as a small shared whitelist), retaining the
early post-clear assignment, T rearming and 3FC telemetry. Use the foreground
RAM wrapper only if further reduction is needed. Do not replace this with a
periodic interrupt or MSG_USB_PLUG wakeup; the former lacks a deadline guarantee
and the latter occurs after the initial reconnect.

## Result

PASS: AS3000 3.01, Neo 3.01 and Neo 3.15, with the requested applet order and
natural entry into their early USB clears. Raw capture files are disposable.
The existing assembly and device-test binary were not modified. Binary SHA256
remains `8e11fed377bb5952b5c4607526c7bb06f737bf904932b61dac1143014fcb5b2e`.

## Erase-fault cleanup and the preceding SmallROM restart

A subsequent static audit found a separate large stage-1 cost that the captures
above did not include: the deferred restart's inline SRAM clear. The same ten
bytes occur on both USB restart branches and the serial restart branch in each
reviewed SmallROM:

```asm
clr.l   (a4)+
cmpa.l  #limit,a4
bcs.s   clear_loop
```

| SmallROM | Two USB clear-loop PCs | Serial clear-loop PC | Start → exclusive limit | Iterations |
| -------- | ---------------------- | -------------------- | ----------------------- | ---------- |
| AS3000   | `402262`, `402338`     | `4031FE`             | `418 → 2FFF0`           | 48,886     |
| Neo 3.01 | `4016F2`, `4017C8`     | `4026B0`             | `418 → 6FFF0`           | 114,422    |
| Neo 3.15 | `401872`, `401948`     | `402706`             | `418 → 6FFF0`           | 114,422    |

Continuous stage-1 tracing adds roughly 146,658 / 343,266 trace exceptions to
this clear alone. The candidate optimization is to recognize the actual loop
at the saved next PC, validate its operands and starting A4, perform the same
clear inside the trace handler (where live T is already clear), and advance the
saved PC past the loop. Preserve other registers/SR bits and reproduce final
A4 and CMPA NZVC flags exactly. In particular, preserve X. This runs the required
clear without per-instruction tracing; it does not leave stale RAM. Resident
code and 3FC telemetry are below the first cleared byte, 418.

The worker's own final cleanup is short. Its shared cleanup signatures are
already checked by `find-erase-cleanup.py`: AS3000 ROM `40309E`, Neo 3.01
`402550`, Neo 3.15 `4025A0`. Those addresses refer to the ROM source of a worker
that executes from a RAM copy. Keep the flash read-array command, protection
restore and register/stack unwind. Directly jumping out of the bus-error handler
to SmallROM restart would bypass them and the updater's response handling.

After SP is reset, another ordinary returning-call suspension target is SmallROM
LCD initialization: AS3000 `400644` returns to `400A98`; Neo 3.01 `4007C0`
returns to `4011E8`; Neo 3.15 `4007C0` returns to `40124A`. These call/return
addresses are statically verified. This section proposes stage-1 optimizations;
no new fast-clear or return-trampoline binary has been implemented or tested.
