/* Independent scan tables drive actual MatIEC-generated C, without mocked FBs.
 * See iec_semantics_references.md for scope, reference semantics and exclusions. */
#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "POUS.h"
#include "POUS.c"
TIME __CURRENT_TIME;
BOOL __DEBUG;
uint8_t set_hardware_pwm(uint8_t pin, float frequency, float duty) {
    (void)pin; (void)frequency; (void)duty;
    assert(!"Unexpected physical IO call in semantic fixture"); return 0;
}
static long long nanos(TIME value) {
    return (long long)value.tv_sec * 1000000000LL + value.tv_nsec;
}
static void now(long long ns) {
    __CURRENT_TIME.tv_sec = ns / 1000000000LL;
    __CURRENT_TIME.tv_nsec = ns % 1000000000LL;
}
static void timers(void) {
    /* Each row specifies absolute time, three inputs, Q and elapsed time.
       Start near a second boundary; exact deadline and 1ns before are distinct. */
    static const struct { long long ns; int on,off,pulse,oq,fq,pq; long long ot,ft,pt; } rows[] = {
      {950000000,0,0,0,0,0,0,0,0,0},
      {960000000,1,1,1,0,1,1,0,0,0},
      {1000000000,1,0,0,0,1,1,40000000,0,40000000},
      {1020000000,1,0,1,0,1,1,60000000,20000000,60000000},
      {1059999999,1,0,1,0,1,1,99999999,59999999,99999999},
      {1060000000,1,0,1,1,1,0,100000000,60000000,100000000},
      {1060000001,1,0,1,1,1,0,100000000,60000001,100000000},
      {1099999999,1,0,1,1,1,0,100000000,99999999,100000000},
      {1100000000,1,0,1,1,0,0,100000000,100000000,100000000},
      {1150000000,0,1,0,0,1,0,0,0,0},
      {1160000000,1,0,1,0,1,1,0,0,0},
      {1190000000,0,1,0,0,1,1,0,0,30000000},
      {1200000000,1,0,0,0,1,1,0,0,40000000},
      {1260000000,1,0,0,0,1,0,60000000,60000000,0},
      {1299999999,1,0,1,0,1,1,99999999,99999999,0},
      {1300000000,1,0,1,1,0,1,100000000,100000000,1},
    };
    TIMERMAIN p = {0}; TIMERMAIN_init__(&p, 0);
    for (unsigned i=0; i<sizeof(rows)/sizeof(rows[0]); ++i) {
        now(rows[i].ns); p.ONINPUT.value=rows[i].on; p.OFFINPUT.value=rows[i].off;
        p.PULSEINPUT.value=rows[i].pulse; TIMERMAIN_body__(&p);
        printf("timer scan=%u time=%lld Q=%d/%d/%d ET=%lld/%lld/%lld\n", i, rows[i].ns,
          p.ONDELAY.Q.value,p.OFFDELAY.Q.value,p.PULSE.Q.value,
          nanos(p.ONDELAY.ET.value),nanos(p.OFFDELAY.ET.value),nanos(p.PULSE.ET.value)); fflush(stdout);
        assert(p.ONDELAY.Q.value==rows[i].oq && p.OFFDELAY.Q.value==rows[i].fq && p.PULSE.Q.value==rows[i].pq);
        assert(nanos(p.ONDELAY.ET.value)==rows[i].ot && nanos(p.OFFDELAY.ET.value)==rows[i].ft && nanos(p.PULSE.ET.value)==rows[i].pt);
    }
    /* Two instances must not share timer state. */
    TIMERMAIN other = {0}; TIMERMAIN_init__(&other,0);
    other.ONINPUT.value=1; TIMERMAIN_body__(&other);
    assert(!other.ONDELAY.Q.value && nanos(other.ONDELAY.ET.value)==0);
    assert(p.ONDELAY.Q.value && nanos(p.ONDELAY.ET.value)==100000000);
}
static void counters(void) {
    static const struct {int u,d,r,l,up,down,both;} rows[] = {
      {0,0,0,0,0,0,0}, {0,0,0,1,0,3,3}, {0,0,0,0,0,3,3},
      {1,0,0,0,1,3,3}, {1,0,0,0,1,3,3}, {0,1,0,0,1,2,2},
      {0,1,0,0,1,2,2}, {0,0,0,0,1,2,2}, {1,1,0,0,2,1,2},
      {0,0,0,0,2,1,2}, {1,0,0,0,3,1,3}, {0,0,0,0,3,1,3},
      {1,0,0,0,3,1,3}, {0,1,0,0,3,0,2}, {0,0,0,0,3,0,2},
      {0,1,0,0,3,0,1}, {0,0,0,0,3,0,1}, {0,1,0,0,3,0,0},
      {0,0,0,0,3,0,0}, {0,1,0,0,3,0,0}, {1,1,1,1,0,3,0},
      {1,1,0,0,0,3,0}, {0,0,0,0,0,3,0}, {1,1,0,1,1,3,3},
    };
    COUNTERMAIN p={0}; COUNTERMAIN_init__(&p,0);
    for(unsigned i=0;i<sizeof(rows)/sizeof(rows[0]);++i) {
        p.UPINPUT.value=rows[i].u;p.DOWNINPUT.value=rows[i].d;
        p.RESETINPUT.value=rows[i].r;p.LOADINPUT.value=rows[i].l;COUNTERMAIN_body__(&p);
        printf("counter scan=%u CV=%d/%d/%d\n",i,p.UPCOUNTER.CV.value,p.DOWNCOUNTER.CV.value,p.BOTHCOUNTER.CV.value);fflush(stdout);
        assert(p.UPCOUNTER.CV.value==rows[i].up && p.DOWNCOUNTER.CV.value==rows[i].down && p.BOTHCOUNTER.CV.value==rows[i].both);
        assert(p.UPCOUNTER.Q.value==(rows[i].up>=3) && p.DOWNCOUNTER.Q.value==(rows[i].down==0));
        assert(p.BOTHCOUNTER.QU.value==(rows[i].both>=3) && p.BOTHCOUNTER.QD.value==(rows[i].both==0));
    }
}
static void edges(void) {
    static const struct {int clk,set,reset,rise,fall,sr,rs;} rows[] = {
      {1,0,1,1,0,0,0}, {1,0,0,0,0,0,0}, {0,1,0,0,1,1,1},
      {0,0,0,0,0,1,1}, {1,1,1,1,0,1,0}, {1,0,0,0,0,1,0},
      {0,0,1,0,1,0,0}, {0,0,0,0,0,0,0}, {1,1,0,1,0,1,1},
    };
    EDGEMAIN p={0}; EDGEMAIN_init__(&p,0);
    for(unsigned i=0;i<sizeof(rows)/sizeof(rows[0]);++i) {
        p.CLOCKINPUT.value=rows[i].clk;p.SETINPUT.value=rows[i].set;p.RESETINPUT.value=rows[i].reset;EDGEMAIN_body__(&p);
        printf("edge/latch scan=%u Q=%d/%d/%d/%d\n",i,p.RISING.Q.value,p.FALLING.Q.value,p.SETLATCH.Q1.value,p.RESETLATCH.Q1.value);fflush(stdout);
        assert(p.RISING.Q.value==rows[i].rise && p.FALLING.Q.value==rows[i].fall);
        assert(p.SETLATCH.Q1.value==rows[i].sr && p.RESETLATCH.Q1.value==rows[i].rs);
    }
    EDGEMAIN other={0};EDGEMAIN_init__(&other,0);other.CLOCKINPUT.value=1;EDGEMAIN_body__(&other);
    assert(other.RISING.Q.value && !other.SETLATCH.Q1.value && p.SETLATCH.Q1.value);
}
static void types(void) {
    TYPESMAIN p={0};TYPESMAIN_init__(&p,0);
    static const int bases[]={0,-100,100,100000,-100000};
    for(unsigned n=0;n<sizeof(bases)/sizeof(bases[0]);++n) {
        p.BASE.value=bases[n];TYPESMAIN_body__(&p);
        assert(p.SUMVALUE.value==5*bases[n] && p.ENABLEDCOUNT.value==3);
        assert(p.COPIED.value.VALUE==bases[n]-11 && !p.COPIED.value.ENABLED);
        for(int i=0;i<5;++i) {
            assert(p.SAMPLES.value.table[i].VALUE==(i==1?999:bases[n]+(i-2)*11));
            assert(p.SAMPLES.value.table[i].ENABLED==(i%2==0));
        }
        printf("array/struct base=%d sum=%d copied=%d\n",bases[n],p.SUMVALUE.value,p.COPIED.value.VALUE);
    }
}
static STRING str(const char *text) {
    STRING value={0};size_t len=strlen(text);assert(len<=STR_MAX_LEN);
    value.len=len;memcpy(value.body,text,len);return value;
}
static void equal(STRING value,const char *expected) {
    assert(value.len==strlen(expected) && !memcmp(value.body,expected,value.len));
}
static void strings(void) {
    STRINGMAIN p={0};STRINGMAIN_init__(&p,0);
    p.INPUTTEXT.value=str("ABCDEF");p.OTHERTEXT.value=str("CD");STRINGMAIN_body__(&p);
    assert(p.TEXTLENGTH.value==6 && p.FOUNDPOSITION.value==3);
    equal(p.LEFTTEXT.value,"ABC");equal(p.RIGHTTEXT.value,"DEF");equal(p.MIDDLETEXT.value,"BCD");
    equal(p.JOINEDTEXT.value,"ABCDEFCD");equal(p.INSERTEDTEXT.value,"ABCDCDEF");
    equal(p.DELETEDTEXT.value,"ADEF");equal(p.REPLACEDTEXT.value,"ACDDEF");
    p.INPUTTEXT.value=str("");p.OTHERTEXT.value=str("X");STRINGMAIN_body__(&p);
    assert(p.TEXTLENGTH.value==0 && p.FOUNDPOSITION.value==0);
    equal(p.LEFTTEXT.value,"");equal(p.RIGHTTEXT.value,"");equal(p.MIDDLETEXT.value,"");equal(p.JOINEDTEXT.value,"X");
    p.INPUTTEXT.value=str("A");p.OTHERTEXT.value=str("");STRINGMAIN_body__(&p);
    equal(p.LEFTTEXT.value,"A");equal(p.RIGHTTEXT.value,"A");equal(p.MIDDLETEXT.value,"");equal(p.JOINEDTEXT.value,"A");
    char full[STR_MAX_LEN+1];memset(full,'Z',STR_MAX_LEN);full[STR_MAX_LEN]=0;
    p.INPUTTEXT.value=str(full);p.OTHERTEXT.value=str("overflow");STRINGMAIN_body__(&p);
    assert(p.TEXTLENGTH.value==STR_MAX_LEN);equal(p.JOINEDTEXT.value,full);
    equal(p.LEFTTEXT.value,"ZZZ");equal(p.RIGHTTEXT.value,"ZZZ");
    printf("STRING normal/empty/short/capacity=%d verified\n",STR_MAX_LEN);
}
static void conversions(void) {
    static const struct {int16_t s;uint16_t u;int32_t d;int b;float real;int rounded;} rows[]={
      {-32768,0,INT32_MIN,0,-32768.0f,-32768}, {-1,65535,-1,1,-1.0f,-1},
      {0,32768,0,0,0.0f,0}, {1,1,1,1,1.0f,1}, {32767,65534,INT32_MAX,1,32767.0f,32767},
      {42,42,42,0,1.25f,1}, {-42,42,-42,1,-1.25f,-1}, {17,17,17,1,1.75f,2}, {-17,17,-17,0,-1.75f,-2},
    };
    CONVMAIN p={0};CONVMAIN_init__(&p,0);
    for(unsigned i=0;i<sizeof(rows)/sizeof(rows[0]);++i) {
        p.SIGNEDSMALL.value=rows[i].s;p.UNSIGNEDSMALL.value=rows[i].u;p.SIGNEDWIDE.value=rows[i].d;
        p.LOGICAL.value=rows[i].b;p.EXACTREAL.value=rows[i].real;CONVMAIN_body__(&p);
        assert(p.ASDINT.value==rows[i].s && p.ASUDINT.value==rows[i].u && p.ASLINT.value==rows[i].d);
        assert(p.ASREAL.value==(float)rows[i].s && p.ASINT.value==rows[i].rounded);
        assert(p.BOOLINT.value==rows[i].b && p.BACKBOOL.value==(rows[i].s!=0));
        assert(p.ASWORD.value==rows[i].u && p.BACKUINT.value==rows[i].u);
        printf("conversion row=%u signed=%d unsigned=%u real=%g result=%d\n",i,rows[i].s,rows[i].u,rows[i].real,p.ASINT.value);
    }
}
int main(int argc,char **argv) {
    assert(argc==2);int which=atoi(argv[1]);
    switch(which) {case 1:timers();break;case 2:counters();break;case 3:edges();break;
      case 4:types();break;case 5:strings();break;case 6:conversions();break;default:abort();}
    printf("SEMANTIC CASE %d PASSED\n",which);return 0;
}
