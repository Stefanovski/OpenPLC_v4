(* Minimal target-link regression. Host build only, no device installation. *)
PROGRAM MAIN
VAR
    InputValue : REAL := 1.75;
    OutputValue : INT;
END_VAR
OutputValue := REAL_TO_INT(InputValue);
END_PROGRAM
CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task0(INTERVAL := T#10ms, PRIORITY := 1);
PROGRAM instance0 WITH task0 : MAIN;
END_RESOURCE
END_CONFIGURATION
