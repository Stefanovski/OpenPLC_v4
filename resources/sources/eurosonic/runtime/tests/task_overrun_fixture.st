(* Fault-injection fixture. Installation/execution requires exclusive approval.
   No located IO, RETAIN, clock mutation, interrupt or scheduler manipulation.
   The finite loop runs once after 50 successful20ms scans. *)
PROGRAM MAIN
VAR
    ScanCount : UDINT;
    WorkCounter : UDINT;
    LoopIndex : DINT;
END_VAR
ScanCount := ScanCount + 1;
IF ScanCount = 50 THEN
    FOR LoopIndex := 1 TO 100000000 DO
        WorkCounter := WorkCounter + 1;
    END_FOR;
END_IF;
END_PROGRAM
CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task_overrun(INTERVAL := T#20ms, PRIORITY := 1);
PROGRAM instance0 WITH task_overrun : MAIN;
END_RESOURCE
END_CONFIGURATION
