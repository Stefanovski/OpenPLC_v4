(* Development bench fixture. NO physical I/O, no USON, no file writes.
   Only virtual customer word indexes 1700..1710 (PlcCustomerData.h).
   This fixture CHANGES THE RETAIN SCHEMA. Back up the entire two-slot FRAM
   region [0x1A00, 0x1FE0) and establish a verified raw restore path BEFORE use.

   Arm with Command=0. Then set RequestedValue and a nonzero Sequence, finally
   Command=16#A55A. Both values change once: retained=value, volatile=value+1.
   Set Command=0 and observe Armed=1 before STOP/START or warm reset.
   After restart: retained must survive, volatile must return to 7.
*)
PROGRAM FAST
VAR RETAIN
    RetainedValue : UINT := 12345;
END_VAR
VAR
    Command AT %IW1700 : UINT;
    RequestedValue AT %IW1701 : UINT;
    Sequence AT %IW1702 : UINT;
    RetainedResult AT %QW1703 : UINT;
    VolatileResult AT %QW1704 : UINT;
    AcknowledgedSequence AT %QW1705 : UINT;
    RetainStatus AT %QW1706 : UINT;
    FastScans AT %QW1707 : UINT;
    ArmedResult AT %QW1710 : UINT;
END_VAR
VAR
    VolatileValue : UINT := 7;
    LastSequence : UINT := 0;
    Armed : BOOL := FALSE;
    Scans : UINT := 0;
    StatusValue : UINT := 0;
END_VAR
IF Command = UINT#0 THEN Armed := TRUE; END_IF;
IF Armed AND (Command = UINT#16#A55A) AND (Sequence <> LastSequence) THEN
    RetainedValue := RequestedValue;
    VolatileValue := RequestedValue + UINT#1;
    LastSequence := Sequence;
    Armed := FALSE;
END_IF;
Scans := Scans + UINT#1;
RetainedResult := RetainedValue;
VolatileResult := VolatileValue;
AcknowledgedSequence := LastSequence;
FastScans := Scans;
ArmedResult := BOOL_TO_UINT(Armed);
{{
    extern int plc_retain_status(void);
    __SET_VAR(data__->, STATUSVALUE, , (UINT)plc_retain_status());
}}
RetainStatus := StatusValue;
END_PROGRAM

PROGRAM SLOW
VAR
    SlowScans AT %QW1708 : UINT;
END_VAR
VAR
    Scans : UINT := 0;
END_VAR
Scans := Scans + UINT#1;
SlowScans := Scans;
END_PROGRAM

PROGRAM BACKGROUND
VAR
    BackgroundScans AT %QW1709 : UINT;
END_VAR
VAR
    Scans : UINT := 0;
END_VAR
Scans := Scans + UINT#1;
BackgroundScans := Scans;
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task_fast(INTERVAL := T#10ms, PRIORITY := 0);
TASK task_slow(INTERVAL := T#50ms, PRIORITY := 1);
TASK task_background(INTERVAL := T#100ms, PRIORITY := 2);
PROGRAM instance0 WITH task_fast : FAST;
PROGRAM instance1 WITH task_slow : SLOW;
PROGRAM instance2 WITH task_background : BACKGROUND;
END_RESOURCE
END_CONFIGURATION
