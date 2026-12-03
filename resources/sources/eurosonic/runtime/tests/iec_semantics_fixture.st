(* Host/ARM compilation fixture only. Standard counter/edge FBs contain internal
   RETAIN state: this fixture is NOT authorized for installation on a device. *)
TYPE
    SAMPLE_RECORD : STRUCT
        Value : DINT;
        Enabled : BOOL;
    END_STRUCT;
    SAMPLE_ARRAY : ARRAY [-2..2] OF SAMPLE_RECORD;
END_TYPE

PROGRAM TIMERMAIN
VAR
    OnInput, OffInput, PulseInput : BOOL;
    OnDelay : TON;
    OffDelay : TOF;
    Pulse : TP;
END_VAR
OnDelay(IN := OnInput, PT := T#100ms);
OffDelay(IN := OffInput, PT := T#100ms);
Pulse(IN := PulseInput, PT := T#100ms);
END_PROGRAM

PROGRAM COUNTERMAIN
VAR
    UpInput, DownInput, ResetInput, LoadInput : BOOL;
    UpCounter : CTU;
    DownCounter : CTD;
    BothCounter : CTUD;
END_VAR
UpCounter(CU := UpInput, R := ResetInput, PV := 3);
DownCounter(CD := DownInput, LD := LoadInput, PV := 3);
BothCounter(CU := UpInput, CD := DownInput, R := ResetInput, LD := LoadInput, PV := 3);
END_PROGRAM

PROGRAM EDGEMAIN
VAR
    ClockInput, SetInput, ResetInput : BOOL;
    Rising : R_TRIG;
    Falling : F_TRIG;
    SetLatch : SR;
    ResetLatch : RS;
END_VAR
Rising(CLK := ClockInput);
Falling(CLK := ClockInput);
SetLatch(S1 := SetInput, R := ResetInput);
ResetLatch(S := SetInput, R1 := ResetInput);
END_PROGRAM

PROGRAM TYPESMAIN
VAR
    Samples : SAMPLE_ARRAY;
    Copied : SAMPLE_RECORD;
    Index : INT;
    Base : DINT;
    SumValue : DINT;
    EnabledCount : INT;
END_VAR
SumValue := 0;
EnabledCount := 0;
FOR Index := -2 TO 2 DO
    Samples[Index].Value := Base + INT_TO_DINT(Index) * 11;
    Samples[Index].Enabled := (Index MOD 2) = 0;
    SumValue := SumValue + Samples[Index].Value;
    IF Samples[Index].Enabled THEN EnabledCount := EnabledCount + 1; END_IF;
END_FOR;
Copied := Samples[-1];
Samples[-1].Value := 999;
END_PROGRAM

PROGRAM STRINGMAIN
VAR
    InputText, OtherText : STRING;
    LeftText, RightText, MiddleText, JoinedText : STRING;
    InsertedText, DeletedText, ReplacedText : STRING;
    TextLength, FoundPosition : INT;
END_VAR
TextLength := LEN(InputText);
LeftText := LEFT(InputText, 3);
RightText := RIGHT(InputText, 3);
MiddleText := MID(InputText, 3, 2);
JoinedText := CONCAT(InputText, OtherText);
InsertedText := INSERT(InputText, OtherText, 2);
DeletedText := DELETE(InputText, 2, 2);
ReplacedText := REPLACE(InputText, OtherText, 2, 2);
FoundPosition := FIND(InputText, OtherText);
END_PROGRAM

PROGRAM CONVMAIN
VAR
    SignedSmall : INT;
    UnsignedSmall : UINT;
    SignedWide : DINT;
    Logical : BOOL;
    ExactReal : REAL;
    AsDint : DINT;
    AsUdint : UDINT;
    AsLint : LINT;
    AsReal : REAL;
    AsInt : INT;
    BoolInt : INT;
    BackBool : BOOL;
    AsWord : WORD;
    BackUint : UINT;
END_VAR
AsDint := INT_TO_DINT(SignedSmall);
AsUdint := UINT_TO_UDINT(UnsignedSmall);
AsLint := DINT_TO_LINT(SignedWide);
AsReal := INT_TO_REAL(SignedSmall);
AsInt := REAL_TO_INT(ExactReal);
BoolInt := BOOL_TO_INT(Logical);
BackBool := INT_TO_BOOL(SignedSmall);
AsWord := UINT_TO_WORD(UnsignedSmall);
BackUint := WORD_TO_UINT(AsWord);
END_PROGRAM

CONFIGURATION Config0
RESOURCE Res0 ON PLC
TASK task0(INTERVAL := T#10ms, PRIORITY := 1);
PROGRAM timerInstance WITH task0 : TIMERMAIN;
PROGRAM counterInstance WITH task0 : COUNTERMAIN;
PROGRAM edgeInstance WITH task0 : EDGEMAIN;
PROGRAM typesInstance WITH task0 : TYPESMAIN;
PROGRAM stringInstance WITH task0 : STRINGMAIN;
PROGRAM convInstance WITH task0 : CONVMAIN;
END_RESOURCE
END_CONFIGURATION
