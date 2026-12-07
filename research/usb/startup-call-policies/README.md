# Connected-startup call step-over policies

Reviewed 2026-12-02. The three captures each need **five observed call edges kept
traced**: three discard their caller's return frame, and two enclose the USB
hook. The other observed ordinary calls returned through their original,
unmodified return slots. These are candidate policies for a return-trampoline
implementation, not a tested optimized bootstrap binary.

## Exact lists

Addresses are instruction PCs / effective callee entries, hexadecimal. The
`must_trace_into` and `not_safe_to_step_over` arrays distinguish goal reachability
from broken return-frame assumptions. `observed_safe_to_step_over` provides the
opposite, larger whitelist, with caller PC, resolved target, continuation PC and
invocation/return counts. A call edge is a caller/target pair: an indirect call
site can have multiple targets.

| ROM                        | Observed ordinary call edges | Intact returning edges | Must enter | Unsafe return frame |
| -------------------------- | ---------------------------: | ---------------------: | ---------: | ------------------: |
| [AS3000 3.01](as3000.json) |                          403 |                    398 |          5 |                   3 |
| [Neo 3.01](neo_3_01.json)  |                          388 |                    383 |          5 |                   3 |
| [Neo 3.15](neo_3_15.json)  |                          463 |                    458 |          5 |                   3 |

### Three unsafe edges on each ROM

These were actually abandoned by an absolute SP reset. A trampoline left in the
original return slot would not regain control.

| ROM      | Call PC → effective target | Why not step over                                                  |
| -------- | -------------------------- | ------------------------------------------------------------------ |
| AS3000   | `400ACC → 400BD8`          | Run-main wrapper enters main startup, which resets SP at `4C007A`. |
| AS3000   | `400BD8 → 4FFF98`          | Main trailer tail-jumps into that same SP-resetting startup.       |
| AS3000   | `4C7464 → 4C0068`          | Foreground entry resets SP at `4C0068`.                            |
| Neo 3.01 | `40121C → 401328`          | Run-main wrapper enters startup, which resets SP at `5C007A`.      |
| Neo 3.01 | `401328 → 5FFF98`          | Main trailer tail-jumps into that same startup.                    |
| Neo 3.01 | `5C6CB6 → 5C0068`          | Foreground entry resets SP at `5C0068`.                            |
| Neo 3.15 | `4012D4 → 40143E`          | Run-main wrapper enters startup, which resets SP at `410082`.      |
| Neo 3.15 | `40143E → 46FF98`          | Main trailer tail-jumps into that same startup.                    |
| Neo 3.15 | `4171C6 → 410070`          | Foreground entry resets SP at `410070`.                            |

AS3000 resets to SP=`3FFF0`; both Neos reset to `7FFF0`. SmallROM also sets SP
at `40053C` / `4005BC` before its startup calls, but the capture starts before
that instruction without an outstanding caller, so it is not an additional
observed unsafe call edge.

### Two target-containing edges on each ROM

These have ordinary call frames but **must be entered to reach the mode clear**.
They remain open when the capture stops at the post-clear hook. This does not
prove that they never return during later USB disconnect/cleanup.

| ROM      | Call PC → effective target | Continuation if it returns |
| -------- | -------------------------- | -------------------------- |
| AS3000   | `4C7E28 → 4C7E62`          | `4C7E2A`                   |
| AS3000   | `4C7F00 → 4CC4BE`          | `4C7F06`                   |
| Neo 3.01 | `5C767A → 5C76B4`          | `5C767C`                   |
| Neo 3.01 | `5C7728 → 5CC0E2`          | `5C772E`                   |
| Neo 3.15 | `417C7E → 417D0E`          | `417C82`                   |
| Neo 3.15 | `417D8C → 41CA36`          | `417D92`                   |

The AS3000 attach dispatcher returned **304 times** before its 305th invocation
entered USB setup. "It returned previously" is therefore insufficient to decide
whether stepping over the next invocation would miss the flag write.

The small effective-target lists for the captured route are:

```text
AS3000: 400BD8 4FFF98 4C0068 4C7E62 4CC4BE
Neo301: 401328 5FFF98 5C0068 5C76B4 5CC0E2
Neo315: 40143E 46FF98 410070 417D0E 41CA36
```

## Calls that _were_ safe on the observed path

The large applet-initialization and startup-selection calls from
[the startup report](../connected-startup.md) all returned with their original
return slots intact, as did native Sleep and the ordinary calls in interrupt
handlers. No return-slot rewriting was observed in these calls. The JSON
whitelists include every observed intact-returning edge, not just these examples.

Neo 3.15's `412DB2 → 000490` deserves special treatment. Its wrapper copies
`412EB6..413078` to scratch RAM. The audit also instrumented actual RAM opcodes:
the worker executes RTS at `000650`, returns to `412DB4`, restores the expected
SP, and does not rewrite its return slot. It is not a nonreturning call. This is
an edge/image-specific observation; address `490` alone is not a globally safe
callee identity because other workers can be copied there.

Normal stack allocation, register saves, LINK/UNLK and balanced epilogues are
not inherently unsafe. The relevant condition is regaining control through the
same return slot with the caller's expected SP. Conversely, a plain tail JMP
need not be unsafe: the eventual RTS can still use the existing caller's frame.
All observed resolved JMP edges are retained separately in each JSON file.

## Exception and A-line handling

A-line instructions are **tail dispatch**, not normal calls that return to
`opcode-PC + 2`. The stock handler discards its exception frame and enters the
native syscall; its RTS uses the return address already supplied by the JSR to
the syscall stub. Each capture recorded 22 distinct A-line sites (397 executions
on AS3000, 93 on each Neo). They are listed under `aline_tail_dispatches`, outside
the ordinary-call lists. Patch the JSR's return slot, or the native entry's return
slot after dispatch; do not fabricate a return after the A-line word.

Native Sleep is public table **slot `0x35`**, encoded as A-line word **`A0D4`**
(the dispatcher uses `opcode & 03FC` as its table byte offset). The earlier
`A035` notation in conversation was incorrect.

The analyzer separates IRQ frames from ordinary calls and accounts for RTE.
AS3000 announced RTS at `4D12C2` before accepting IRQ5 on 304 occasions. Those
announcements were not executed returns; buffering the exception stack writes
and canceling the preempted debugger event avoids counting the RTS twice.
Ordinary function returns, including returns inside IRQ handlers, then reconcile
without unmatched returns on all three ROMs.

A return trampoline must preserve the callee's _returned_ registers/CCR/SR and
set T in that returned state. Restoring the pre-call SR would undo intentional
interrupt-mask or flag changes made by the callee.

## Additional static exclusions before the captured continuation

The capture begins at SmallROM's warm entry, not at the real erase fault or
Manager reply. The following SmallROM calls are outside that dynamic coverage
but statically call an entry that resets SP and discards their caller frame:

| ROM      | Caller PCs                   | Target   |
| -------- | ---------------------------- | -------- |
| AS3000   | `402272`, `402348`, `40320A` | `40051E` |
| Neo 3.01 | `401702`, `4017D8`, `4026BC` | `40059E` |
| Neo 3.15 | `401882`, `401958`, `402712` | `40059E` |

Both USB restart branches and the serial restart branch are included. The JSON
also records structurally verified reset-SP/clear-A6/tail-JMP stubs, including
the main header and RAM-applet-loader trailer aliases. These static entries are
labeled separately from executed evidence. This is not a proof about every
unexecuted function in the ROM, including arbitrary reset/longjmp/app-switch
paths that other user actions or applets might invoke.

The preceding inline SRAM-clear loop is not a call. A call step-over policy
will not accelerate it; it still needs a separate fast-clear treatment or other
explicit handling described in the startup report.

## Coverage, checks, and reproduction

All ROM hashes and applet hashes are included in the JSON. The applets are
DebugTool, MicroPython and AlphaWordPlus from `/tmp/applets`, in that order. Each
capture verifies their native MSG_INIT dispatch and stops at `4CC5AC`, `5CC16E`
or `41CAC8`. It observes actual caller SP, return address, effective targets,
RTS/RTE, absolute SP assignments, IRQ/A-line entries and stack writes. Unlike the
previous instruction trace, call events are not suppressed by loop detection.

The three runs checked **1,087,234 / 1,906,274 / 1,845,638 stack writes**. Every
call invocation reconciles as returned, abandoned by a stack reset, or still
active at the endpoint. There are zero unmatched returns, unresolved effective
addresses, or observed return-slot rewrites. Extra breakpoints from decoding
every even flash address do not imply execution; only hit sites enter the lists.

AS3000 uses its local PDIUSBD11 attach/reset transport. Neo uses the same explicit
cable GPIO fixtures as the startup report; USB controller enumeration is not
claimed. Guest T remains off during the audit. Neither a filtered guest tracer
nor injected return trampolines were run, so timing-dependent branch coverage
under the proposed filter remains a required implementation test.

```sh
python3 betasync/research/usb/capture-connected-startup.py /tmp/calls-as --variant as3000 --call-audit
python3 betasync/research/usb/capture-connected-startup.py /tmp/calls-n301 --variant neo_3_01 --call-audit
python3 betasync/research/usb/capture-connected-startup.py /tmp/calls-n321 --variant neo_3_15 --call-audit
python3 betasync/research/usb/analyze-startup-calls.py /tmp/calls-as
python3 betasync/research/usb/analyze-startup-calls.py /tmp/calls-n301
python3 betasync/research/usb/analyze-startup-calls.py /tmp/calls-n321
python3 betasync/research/usb/export-startup-call-policy.py /tmp/calls-as /tmp/calls-n301 /tmp/calls-n321
```

Use empty output directories. Raw logs/NVRAM are disposable once the exported
classification is reviewed. The scripts leave the existing bootstrap assembly
and device-test binary unchanged.

**Recommended default:** trace unknown calls. A short denylist/default-step-over
policy is a useful candidate for this exact captured scenario, but absence from
its five entries is not evidence about unexecuted branches. A larger allowlist
of the observed intact-returning edges gives a conservative starting policy;
any new caller/target pair remains traced until audited. Caller/target pairs
are safer keys than callee addresses alone for reused RAM workers.
