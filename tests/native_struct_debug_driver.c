#include <assert.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "POUS.h"
#include "POUS.c"
TIME __CURRENT_TIME;
BOOL __DEBUG;
uint8_t set_hardware_pwm(uint8_t pin, float frequency, float duty)
{
    (void)pin; (void)frequency; (void)duty;
    assert(!"Unexpected hardware call in host regression");
    return 0;
}
MAIN RES0__INSTANCE0;
#include "debug.c"

int main(int argc, char **argv)
{
    assert(argc == 2);
    MAIN_init__(&RES0__INSTANCE0, 0);
    RES0__INSTANCE0.ROOT.value.BEFORE = 0x11223344;
    RES0__INSTANCE0.ROOT.value.INNER.VALUE = 123;
    RES0__INSTANCE0.ROOT.value.INNER.ENABLED = 1;
    RES0__INSTANCE0.ROOT.value.AFTER = 0xaabbccdd;
    RES0__INSTANCE0.ROWS.value.table[1].INNER.VALUE = -42;
    MAIN original = RES0__INSTANCE0;
    DINT replacement = 321;

    if (!strcmp(argv[1], "read-write")) {
        assert(get_var_addr(IDX_ROOT_VALUE) == &RES0__INSTANCE0.ROOT.value.INNER.VALUE);
        assert(get_var_addr(IDX_ROW_VALUE) == &RES0__INSTANCE0.ROWS.value.table[1].INNER.VALUE);
        assert(get_var_size(IDX_ROOT_VALUE) == sizeof(DINT));
        assert(*(DINT *)get_var_addr(IDX_ROOT_VALUE) == 123);
        memcpy(get_var_addr(IDX_ROOT_VALUE), &replacement, sizeof replacement);
        original.ROOT.value.INNER.VALUE = replacement;
        assert(!memcmp(&original, &RES0__INSTANCE0, sizeof original));
        assert(get_var_addr(VAR_COUNT) == 0);
    } else if (!strcmp(argv[1], "force")) {
        assert(!is_var_forceable(IDX_ROOT_VALUE));
        assert(!is_var_forceable(IDX_ROW_VALUE));
        force_var(IDX_ROOT_VALUE, true, &replacement);
        force_var(IDX_ROW_VALUE, true, &replacement);
        force_var(IDX_ROOT_VALUE, false, 0);
        set_endianness(REVERSE_ENDIANNESS);
        set_trace(IDX_ROOT_VALUE, true, &replacement);
        set_trace(IDX_ROOT_VALUE, false, 0);
        assert(replacement == 321);
        assert(!memcmp(&original, &RES0__INSTANCE0, sizeof original));
        assert(is_var_forceable(IDX_SCALAR));
        force_var(IDX_SCALAR, true, &replacement);
        assert(RES0__INSTANCE0.SCALAR.value == replacement);
        assert(RES0__INSTANCE0.SCALAR.flags & __IEC_FORCE_FLAG);
        trace_reset();
        assert(!(RES0__INSTANCE0.SCALAR.flags & __IEC_FORCE_FLAG));
        assert(RES0__INSTANCE0.ROOT.flags == original.ROOT.flags);
    } else if (!strcmp(argv[1], "retain")) {
        plc_retain_variable_t descriptor;
        int roots = 0, arrays = 0, volatile_records = 0;
        for (uint32_t i = 0; plc_storage_variable(i, &descriptor) == 1; ++i) {
            if (!strcmp(descriptor.name, "RES0__INSTANCE0.ROOT")) {
                assert(descriptor.data == &RES0__INSTANCE0.ROOT.value);
                assert(descriptor.size == sizeof(RECORDDATA));
                RECORDDATA saved;
                memcpy(&saved, descriptor.data, descriptor.size);
                memset(descriptor.data, 0, descriptor.size);
                memcpy(descriptor.data, &saved, descriptor.size);
                assert(!memcmp(&original.ROOT, &RES0__INSTANCE0.ROOT, sizeof original.ROOT));
                ++roots;
            } else if (!strcmp(descriptor.name, "RES0__INSTANCE0.ROWS")) {
                assert(descriptor.data == &RES0__INSTANCE0.ROWS.value);
                assert(descriptor.size == sizeof(RES0__INSTANCE0.ROWS.value));
                unsigned char saved[sizeof(RES0__INSTANCE0.ROWS.value)];
                memcpy(saved, descriptor.data, descriptor.size);
                memset(descriptor.data, 0, descriptor.size);
                memcpy(descriptor.data, saved, descriptor.size);
                assert(!memcmp(&original.ROWS, &RES0__INSTANCE0.ROWS, sizeof original.ROWS));
                ++arrays;
            } else if (!strcmp(descriptor.name, "RES0__INSTANCE0.SCRATCH")) {
                assert(descriptor.size == 0);
                ++volatile_records;
            }
        }
        assert(roots == 1 && arrays == 1 && volatile_records == 1);
        assert(!memcmp(&original, &RES0__INSTANCE0, sizeof original));
    } else assert(!"unknown test mode");
    return 0;
}
