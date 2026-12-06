TYPE
InnerRecord : STRUCT
 Value : DINT;
 Enabled : BOOL;
END_STRUCT;
RecordData : STRUCT
 Before : UDINT;
 Inner : InnerRecord;
 After : UDINT;
END_STRUCT;
RecordArray : ARRAY[-1..1] OF RecordData;
END_TYPE

PROGRAM main
VAR RETAIN
 Root : RecordData;
 Rows : RecordArray;
END_VAR
VAR
 Scratch : RecordData;
 Scalar : DINT;
END_VAR
Scalar := Scalar + 1;
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task0(INTERVAL := T#10ms, PRIORITY := 0);
PROGRAM instance0 WITH task0 : main;
END_RESOURCE
END_CONFIGURATION
